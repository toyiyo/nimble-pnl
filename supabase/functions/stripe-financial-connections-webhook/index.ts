import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";
import { computeAsOfDate } from "../_shared/bankBalanceAsOf.ts";
import { stripeBalanceToDollars } from "../_shared/stripeBalanceDollars.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, stripe-signature",
};

// Fields of the expanded institution that this function reads.
// The Stripe SDK types (18.5.0, 20.1.0) have no `institution` field on
// FinancialConnections.Account. The API can omit the field. Then
// institutionLogoUrl is null.
interface AccountInstitutionImages {
  institution?: {
    icon?: { default?: string | null } | null;
    logo?: { default?: string | null } | null;
  } | null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    console.log("[FC-WEBHOOK] Received webhook");

    const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!stripeKey) {
      throw new Error("Stripe secret key not configured");
    }

    const stripe = new Stripe(stripeKey, { 
      apiVersion: "2025-08-27.basil" as Stripe.LatestApiVersion
    });

    // Verify webhook signature
    const signature = req.headers.get("stripe-signature");
    const webhookSecret = Deno.env.get("STRIPE_FINANCIAL_CONNECTIONS_WEBHOOK_SECRET");
    
    if (!signature || !webhookSecret) {
      console.error("[FC-WEBHOOK] Missing signature or webhook secret");
      return new Response(
        JSON.stringify({ error: "Webhook signature verification failed" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const body = await req.text();
    const event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret);

    console.log("[FC-WEBHOOK] Event type:", event.type);

    // Initialize Supabase client with service role
    const supabaseClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    // Check if event has already been processed (idempotency)
    const { data: existingEvent, error: eventCheckError } = await supabaseClient
      .from("stripe_events")
      .select("stripe_event_id")
      .eq("stripe_event_id", event.id)
      .maybeSingle();

    if (eventCheckError) {
      console.error("[FC-WEBHOOK] Error checking event:", eventCheckError);
      throw eventCheckError;
    }

    if (existingEvent) {
      console.log("[FC-WEBHOOK] Event already processed:", event.id);
      return new Response(
        JSON.stringify({ received: true, message: "Event already processed" }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 200,
        }
      );
    }

    console.log("[FC-WEBHOOK] Processing new event:", event.id);

    // Handle different event types
    switch (event.type) {
      case "financial_connections.account.created": {
        const account = event.data.object as Stripe.FinancialConnections.Account;
        console.log("[FC-WEBHOOK] Account connected:", account.id);

        // Fetch full account with institution/icon details and balance if missing
        let accountDetails = account;
        if (!account.institution || !account.balance) {
          try {
            accountDetails = await stripe.financialConnections.accounts.retrieve(account.id, {
              expand: ["institution"],
            }) as Stripe.FinancialConnections.Account;
            console.log("[FC-WEBHOOK] Enriched account with institution and balance data");
          } catch (fetchError) {
            console.error("[FC-WEBHOOK] Error fetching full account details:", fetchError);
          }
        }

        const institutionLogoUrl = (accountDetails as AccountInstitutionImages).institution?.icon?.default 
          || (accountDetails as AccountInstitutionImages).institution?.logo?.default 
          || null;

        // Get customer ID from account holder
        const customerId = account.account_holder?.customer;
        
        if (!customerId) {
          console.error("[FC-WEBHOOK] No customer ID in account holder");
          break;
        }

        // Fetch customer to get restaurant ID from metadata
        const customer = await stripe.customers.retrieve(customerId);
        const restaurantId = (customer as Partial<Stripe.Customer>).metadata?.restaurant_id;
        
        if (!restaurantId) {
          console.error("[FC-WEBHOOK] No restaurant ID in customer metadata");
          break;
        }

        console.log("[FC-WEBHOOK] Restaurant ID from customer metadata:", restaurantId);

        // Identity-safe reconnect matching (design §4.2): relink the row that
        // matches (restaurant, institution, account_mask) if one exists in a
        // reconnectable state, else insert a new row. Never claim an
        // arbitrary disconnected row at the same institution — with multiple
        // accounts at one bank sharing an institution_name, that used to
        // graft one account's history onto an unrelated row.
        const { data: reconnectData, error: reconnectError } = await supabaseClient
          .rpc("reconnect_connected_bank", {
            p_restaurant_id: restaurantId,
            p_stripe_financial_account_id: account.id,
            p_institution_name: account.institution_name,
            p_institution_logo_url: institutionLogoUrl,
            p_account_mask: account.last4 ?? null,
          })
          .single();

        if (reconnectError) {
          console.error("[FC-WEBHOOK] Error reconnecting bank:", reconnectError);
          throw reconnectError;
        }

        // supabaseClient is untyped (createClient without a Database generic,
        // matching this file's existing convention), so .rpc().single()
        // returns `unknown`.
        const bankData = reconnectData as { id: string };

        // last_sync_at is stamped by stripe-sync-transactions on a
        // successful fetch, not here — see design §4.3/§1 defect #1.

        console.log("[FC-WEBHOOK] Bank stored/updated with ID:", bankData.id);

        // Trigger initial transaction sync
        console.log("[FC-WEBHOOK] Triggering initial transaction sync...");
        try {
          const syncResponse = await fetch(
            `${Deno.env.get("SUPABASE_URL")}/functions/v1/stripe-sync-transactions`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
              },
              body: JSON.stringify({ bankId: bankData.id }),
            }
          );
          
          if (syncResponse.ok) {
            console.log("[FC-WEBHOOK] Initial sync triggered successfully");
          } else {
            const errorText = await syncResponse.text();
            console.error("[FC-WEBHOOK] Failed to trigger initial sync:", errorText);
          }
        } catch (syncError) {
          console.error("[FC-WEBHOOK] Error triggering sync:", syncError);
        }

        // Fetch account details with balance from Stripe (since webhook may not include it)
        let balanceData = accountDetails.balance || account.balance;
        if (!balanceData) {
          console.log("[FC-WEBHOOK] No balance in event, fetching from Stripe...");
          try {
            const fullAccount = await stripe.financialConnections.accounts.retrieve(account.id);
            balanceData = fullAccount.balance;
            console.log("[FC-WEBHOOK] Fetched balance:", balanceData);
          } catch (fetchError) {
            console.error("[FC-WEBHOOK] Error fetching account details:", fetchError);
          }
        }

        // Store account balance info using upsert to handle duplicate events
        // Create balance record even if balance is null (E*TRADE returns null initially)
        const hasBalanceData = balanceData?.current?.usd !== undefined
          || balanceData?.available?.usd !== undefined;
        const balance = stripeBalanceToDollars(balanceData?.current, balanceData?.available);

        // Identity-safe Stripe balance upsert via RPC. The balance identity is
        // the partial unique index (one Stripe row per bank); Stripe rotates
        // fca_ ids on reconnect, so a plain upsert keyed on the fca_ INSERTED a
        // duplicate row and orphaned the old one (incident 2026-07-24). The RPC
        // rotates the fca_ in place on the single existing Stripe row instead.
        // PostgREST cannot express the partial index's WHERE predicate, so this
        // must be an RPC rather than a REST upsert.
        const { error: balanceError } = await supabaseClient
          .rpc("upsert_stripe_bank_balance", {
            p_connected_bank_id: bankData.id,
            p_stripe_financial_account_id: account.id,
            p_account_name: account.display_name || account.institution_name,
            p_account_type: account.subcategory,
            p_account_mask: account.last4,
            p_current_balance: balance.current,
            p_available_balance: balance.available,
            p_currency: "USD",
            p_is_active: true,
            p_as_of_date: new Date().toISOString(),
          });

        if (balanceError) {
          console.error("[FC-WEBHOOK] Error storing/updating balance:", balanceError);
        } else {
          console.log("[FC-WEBHOOK] Balance record", hasBalanceData ? "stored with data" : "created as placeholder");
        }

        // Record event as processed after successful handling
        const { error: recordError } = await supabaseClient
          .from("stripe_events")
          .insert({
            stripe_event_id: event.id,
            event_type: event.type,
          });

        if (recordError) {
          console.error("[FC-WEBHOOK] Error recording event:", recordError);
          // Don't throw - bank is created, just log the error
        } else {
          console.log("[FC-WEBHOOK] Event recorded as processed");
        }

        console.log("[FC-WEBHOOK] Bank account created successfully");
        break;
      }

      case "financial_connections.account.disconnected": {
        const account = event.data.object as Stripe.FinancialConnections.Account;
        console.log("[FC-WEBHOOK] Account disconnected:", account.id);

        // Update bank status
        const { error: updateError } = await supabaseClient
          .from("connected_banks")
          .update({
            status: "disconnected",
            disconnected_at: new Date().toISOString(),
          })
          .eq("stripe_financial_account_id", account.id);

        if (updateError) {
          console.error("[FC-WEBHOOK] Error updating bank:", updateError);
          throw updateError;
        }

        // Record event as processed
        const { error: recordError } = await supabaseClient
          .from("stripe_events")
          .insert({
            stripe_event_id: event.id,
            event_type: event.type,
          });

        if (recordError) {
          console.error("[FC-WEBHOOK] Error recording event:", recordError);
        }

        console.log("[FC-WEBHOOK] Bank status updated to disconnected");
        break;
      }

      case "financial_connections.account.deactivated": {
        const account = event.data.object as Stripe.FinancialConnections.Account;
        console.log("[FC-WEBHOOK] Account deactivated:", account.id);

        // COALESCE inside the RPC keeps the *first* deactivated_at across a
        // redelivered event — the escalation clock must not reset (design §4.1).
        const { error: deactivateError } = await supabaseClient
          .rpc("mark_connected_bank_deactivated", {
            p_stripe_financial_account_id: account.id,
            p_sync_error: "Your bank ended this connection. Reconnect to resume transactions.",
          });

        if (deactivateError) {
          console.error("[FC-WEBHOOK] Error marking bank deactivated:", deactivateError);
          throw deactivateError;
        }

        // Record event as processed
        const { error: recordError } = await supabaseClient
          .from("stripe_events")
          .insert({
            stripe_event_id: event.id,
            event_type: event.type,
          });

        if (recordError) {
          console.error("[FC-WEBHOOK] Error recording event:", recordError);
        }

        console.log("[FC-WEBHOOK] Bank status updated to requires_reauth");
        break;
      }

      case "financial_connections.account.reactivated": {
        const account = event.data.object as Stripe.FinancialConnections.Account;
        console.log("[FC-WEBHOOK] Account reactivated:", account.id);

        const { data: reactivateData, error: reactivateError } = await supabaseClient
          .rpc("mark_connected_bank_reactivated", {
            p_stripe_financial_account_id: account.id,
          })
          .single();

        if (reactivateError) {
          console.error("[FC-WEBHOOK] Error marking bank reactivated:", reactivateError);
          throw reactivateError;
        }

        // See the reconnect_connected_bank cast above for why this is
        // necessary — the client has no Database generic.
        const bank = reactivateData as { id: string } | null;

        // Record event as processed
        const { error: recordError } = await supabaseClient
          .from("stripe_events")
          .insert({
            stripe_event_id: event.id,
            event_type: event.type,
          });

        if (recordError) {
          console.error("[FC-WEBHOOK] Error recording event:", recordError);
        }

        console.log("[FC-WEBHOOK] Bank status restored to connected");

        // Resume syncing now that the authorization is valid again.
        if (bank?.id) {
          console.log("[FC-WEBHOOK] Triggering transaction sync for reactivated bank:", bank.id);
          try {
            const syncResponse = await fetch(
              `${Deno.env.get("SUPABASE_URL")}/functions/v1/stripe-sync-transactions`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
                },
                body: JSON.stringify({ bankId: bank.id }),
              }
            );

            if (syncResponse.ok) {
              console.log("[FC-WEBHOOK] Sync triggered successfully for reactivated bank");
            } else {
              const errorText = await syncResponse.text();
              console.error("[FC-WEBHOOK] Failed to trigger sync for reactivated bank:", errorText);
            }
          } catch (syncError) {
            console.error("[FC-WEBHOOK] Error triggering sync for reactivated bank:", syncError);
          }
        }

        break;
      }

      case "financial_connections.account.refreshed_balance": {
        const account = event.data.object as Stripe.FinancialConnections.Account;
        console.log("[FC-WEBHOOK] Balance refreshed:", account.id);

        // Find the connected bank
        const { data: bank } = await supabaseClient
          .from("connected_banks")
          .select("id")
          .eq("stripe_financial_account_id", account.id)
          .single();

        if (bank && account.balance) {
          // Never invent a date: only include `as_of_date` in the update
          // payload when Stripe actually supplied `balance.as_of`. Omitting
          // the key leaves whatever value is already persisted untouched,
          // rather than stamping `now()` (design §4.4).
          const asOfDate = computeAsOfDate(account.balance.as_of);
          const balance = stripeBalanceToDollars(account.balance.current, account.balance.available);

          // Update balance using stripe_financial_account_id for precise targeting
          const { error: balanceError } = await supabaseClient
            .from("bank_account_balances")
            .update({
              current_balance: balance.current,
              available_balance: balance.available,
              ...(asOfDate !== undefined ? { as_of_date: asOfDate } : {}),
            })
            .eq("stripe_financial_account_id", account.id)
            .eq("connected_bank_id", bank.id); // Keep as safety filter

          if (balanceError) {
            console.error("[FC-WEBHOOK] Error updating balance:", balanceError);
          } else {
            console.log("[FC-WEBHOOK] Balance updated successfully");
          }

          // Record event as processed
          const { error: recordError } = await supabaseClient
            .from("stripe_events")
            .insert({
              stripe_event_id: event.id,
              event_type: event.type,
            });

          if (recordError) {
            console.error("[FC-WEBHOOK] Error recording event:", recordError);
          }
        }
        break;
      }

      case "financial_connections.account.refreshed_transactions": {
        const account = event.data.object as Stripe.FinancialConnections.Account;
        console.log("[FC-WEBHOOK] Transactions refreshed for account:", account.id);

        // Find the connected bank
        const { data: bank } = await supabaseClient
          .from("connected_banks")
          .select("id")
          .eq("stripe_financial_account_id", account.id)
          .single();

        if (bank) {
          console.log("[FC-WEBHOOK] Triggering transaction sync and balance refresh for bank:", bank.id);
          
          // Trigger transaction sync to pull the new transactions
          try {
            const syncResponse = await fetch(
              `${Deno.env.get("SUPABASE_URL")}/functions/v1/stripe-sync-transactions`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
                },
                body: JSON.stringify({ bankId: bank.id }),
              }
            );
            
            if (syncResponse.ok) {
              const syncResult = await syncResponse.json();
              console.log("[FC-WEBHOOK] Transaction sync completed:", syncResult);
            } else {
              const errorText = await syncResponse.text();
              console.error("[FC-WEBHOOK] Transaction sync failed:", errorText);
            }
          } catch (syncError) {
            console.error("[FC-WEBHOOK] Error triggering transaction sync:", syncError);
          }

          // Also refresh balance to keep it in sync with transactions
          try {
            const balanceResponse = await fetch(
              `${Deno.env.get("SUPABASE_URL")}/functions/v1/stripe-refresh-balance`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
                },
                body: JSON.stringify({ bankId: bank.id }),
              }
            );
            
            if (balanceResponse.ok) {
              console.log("[FC-WEBHOOK] Balance refresh triggered successfully");
            } else {
              const errorText = await balanceResponse.text();
              console.error("[FC-WEBHOOK] Balance refresh failed:", errorText);
            }
          } catch (balanceError) {
            console.error("[FC-WEBHOOK] Error triggering balance refresh:", balanceError);
          }

          // Record event as processed
          const { error: recordError } = await supabaseClient
            .from("stripe_events")
            .insert({
              stripe_event_id: event.id,
              event_type: event.type,
            });

          if (recordError) {
            console.error("[FC-WEBHOOK] Error recording event:", recordError);
          }
        } else {
          console.error("[FC-WEBHOOK] Bank not found for account:", account.id);
        }
        break;
      }

      default:
        console.log("[FC-WEBHOOK] Unhandled event type:", event.type);
        // Still record unhandled events to prevent reprocessing
        await supabaseClient
          .from("stripe_events")
          .insert({
            stripe_event_id: event.id,
            event_type: event.type,
          });
    }

    return new Response(
      JSON.stringify({ received: true }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200,
      }
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error("[FC-WEBHOOK] Error:", errorMessage);
    
    return new Response(
      JSON.stringify({ error: errorMessage }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 500,
      }
    );
  }
});
