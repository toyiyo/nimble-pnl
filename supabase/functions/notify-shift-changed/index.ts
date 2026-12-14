// Tell an employee that a published shift they hold changed after the fact.
//
// Design: docs/superpowers/specs/2026-08-15-quiet-publish-live-edit-design.md,
// "Change: the notification". The request body carries only {changeLogId} —
// no decision fields (lesson 2026-07-20). Everything sent is derived from the
// schedule_change_logs row that the trigger (or a SECURITY DEFINER RPC) wrote
// in the same transaction as the shift change. Clients cannot insert change
// logs (20261128120100 deletes that policy), so a malicious or buggy caller
// can only cause a notification that matches what actually happened, to the
// people it happened to.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  authenticateRequest,
  corsHeaders,
  errorResponse,
  handleCorsPreflightRequest,
} from "../_shared/notificationHelpers.ts";
import { safeTz } from "../_shared/timezone.ts";
import { checkShiftChangeValidity, type ShiftChangeLogRow } from "../_shared/shiftChangedNotification.ts";
import {
  claimNotifications,
  emptyClaimAnswer,
  unsentOtherEmployees,
  deliverClaimed,
  summarizeOutcomes,
  type LedgerLink,
  type RpcClient,
} from "../_shared/scheduleNotificationDelivery.ts";
import { makeDeliverDeps } from "../_shared/scheduleNotificationSenders.ts";

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";

interface NotifyShiftChangedPayload {
  changeLogId: string;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return handleCorsPreflightRequest();
  }

  try {
    // Step 1: authenticate the caller. `supabase` here forwards the caller's
    // JWT — the capability check in step 3 needs auth.uid() to resolve, so
    // this client (not a service-role one) is what carries that check.
    const { supabase } = await authenticateRequest(req);

    const { changeLogId }: NotifyShiftChangedPayload = await req.json();
    if (!changeLogId) {
      return errorResponse("changeLogId is required", 400);
    }

    const serviceClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );

    // Step 2: read the row with the service-role client. Refuse when absent.
    const { data: row, error: rowError } = await serviceClient
      .from("schedule_change_logs")
      .select("id, restaurant_id, shift_id, change_type, changed_at, before_data, after_data")
      .eq("id", changeLogId)
      .maybeSingle();

    if (rowError) {
      throw new Error(`Failed to read change log: ${rowError.message}`);
    }
    if (!row) {
      return errorResponse("Change log not found", 404);
    }

    // Step 3: the caller must be able to edit this restaurant's schedule —
    // the same gate as the shifts UPDATE RLS policy
    // (20260730150000_rewrite_collaborator_policies.sql:140-144).
    // restaurant_id is only known after step 2, so nothing sends before this
    // check passes.
    const { data: canEdit, error: capError } = await supabase.rpc("user_has_capability", {
      p_restaurant_id: row.restaurant_id,
      p_capability: "edit:scheduling",
    });
    if (capError) {
      console.error("notify-shift-changed: capability check failed", capError);
    }
    if (!canEdit) {
      return errorResponse("Access denied", 403);
    }

    // Step 4: validity checks (age, change_type, shift_id).
    const validity = checkShiftChangeValidity(row as ShiftChangeLogRow);
    if (!validity.valid) {
      return errorResponse(`Change log is not a valid notify target: ${validity.reason}`, 409);
    }

    // Read the restaurant before the claim: a failure here must not leave a
    // claimed row that no run sends.
    const { data: restaurant, error: restError } = await serviceClient
      .from("restaurants")
      .select("name, timezone")
      .eq("id", row.restaurant_id)
      .maybeSingle();
    if (restError) {
      throw new Error(`Failed to fetch restaurant: ${restError.message}`);
    }

    // Step 5: claim (change, employee) pairs. This is the only latch: the
    // UNIQUE (change_log_id, employee_id) link means a double-click, a client
    // retry, or a publish notifier that already took the pair cannot send it
    // twice (TLA+ NoDuplicateDelivery). A recipient that a partial send missed
    // keeps a 'failed' row, and a retry takes it back.
    // Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
    const rpcClient = serviceClient as unknown as RpcClient;
    // The ledger links of this change, with the status of each row.
    const readLinks = async (): Promise<{ links: LedgerLink[]; error: { message: string } | null }> => {
      const { data, error } = await serviceClient
        .from("schedule_notification_changes")
        .select("employee_id, schedule_notifications!inner(status, claimed_at)")
        .eq("change_log_id", changeLogId)
        .eq("restaurant_id", row.restaurant_id);
      return { links: (data ?? []) as LedgerLink[], error };
    };
    const claims = await claimNotifications(rpcClient, {
      restaurantId: row.restaurant_id,
      from: null,
      to: null,
      source: "shift_change",
      changeLogId,
    });

    if (claims.length === 0) {
      // Nothing free to claim. That is "already notified" only when every
      // ledger row of this change is done (sent or skipped). A row that
      // failed 5 times, or that is in doubt, still needs the employee told.
      // A live claim of another run gives inProgress: that run can still fail.
      const { links, error: linkError } = await readLinks();
      if (linkError) {
        throw new Error(`Failed to read the notification ledger: ${linkError.message}`);
      }
      const answer = emptyClaimAnswer(links);
      return new Response(JSON.stringify(answer.body), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: answer.status,
      });
    }

    // Steps 6-8: derive the message from the claimed rows alone, then send.
    // safeTz guards an invalid stored value, not just an empty one.
    const outcomes = await deliverClaimed(
      claims,
      makeDeliverDeps({
        serviceClient,
        restaurantId: row.restaurant_id,
        restaurantName: restaurant?.name ?? "EasyShiftHQ",
        timeZone: safeTz(restaurant?.timezone),
        resendApiKey: RESEND_API_KEY,
        channels: { email: true, push: true },
      }),
    );

    const { sent, skipped, noChannel, notReached, unconfirmed, httpStatus } = summarizeOutcomes(outcomes);

    // The ledger row stops a second send. notified_at records the first send
    // that reached an employee.
    if (sent > 0) {
      const { error: stampError } = await serviceClient
        .from("schedule_change_logs")
        .update({ notified_at: new Date().toISOString() })
        .eq("id", changeLogId)
        .eq("restaurant_id", row.restaurant_id)
        .is("notified_at", null);
      if (stampError) {
        console.error(`notify-shift-changed: failed to stamp notified_at on ${changeLogId}`, stampError);
      }
    }

    // Other employees of this change that this run did not try: a row that
    // gave up, is in doubt, or is held by another run. The UI shows them, so
    // a send to one employee does not read as a clean success. Null when the
    // read failed: unknown, not zero.
    const runEmployees = new Set(outcomes.map((o) => o.employeeId));
    const after = await readLinks();
    if (after.error) {
      console.error(`notify-shift-changed: ledger read after the send failed for ${changeLogId}`, after.error);
    }
    const unresolved = after.error ? null : unsentOtherEmployees(after.links, runEmployees);

    // Step 9. 502 when an employee was not reached: the UI shows the shortfall.
    // Every row skipped (no visible change, or no channel): nothing went out,
    // so the answer says nothingToSend and the UI does not say "notified".
    const nothing = sent === 0 && notReached === 0;
    // unconfirmed: rows whose result the ledger did not record. The send
    // result stands; the row stays claimed until a claim after the lease.
    const body = {
      sent,
      failed: notReached,
      skipped,
      noChannel,
      unconfirmed,
      unresolved,
      ...(nothing ? { nothingToSend: true } : {}),
    };
    if (unconfirmed > 0) {
      console.error(`notify-shift-changed: ${unconfirmed} ledger mark(s) not recorded for ${changeLogId}`);
    }
    // Nothing went out while some employee still waits (or the count is
    // unknown): 409, so an old client does not read a success.
    const status = nothing && (unresolved === null || unresolved > 0) ? 409 : httpStatus;
    return new Response(JSON.stringify(body), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status,
    });
  } catch (error: unknown) {
    console.error("Error in notify-shift-changed:", error);
    const message = error instanceof Error ? error.message : "An error occurred";
    return errorResponse(message, message === "Access denied" ? 403 : 500);
  }
});
