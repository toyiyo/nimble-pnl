// Deps and dispatch for the MCP publish and notification tools
// (mcpPublishTools.ts). ai-execute-tool calls runPublishTool from one `case`
// group, so that shared file keeps only the registration lines.
//
// Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
import {
  loadScheduleTimeZone,
  runGetPendingNotifications,
  runGetWeekChangeLog,
  runPublishWeek,
  type NotifyAnswer,
  type PublishToolDeps,
} from "./mcpPublishTools.ts";

// The MCP forward stops at 25 s (FORWARD_TIMEOUT_MS in mcp/index.ts). The
// publish tools answer within 18 s of the request start, so the MCP hop and
// a cold start also fit.
const PUBLISH_TOOL_ANSWER_MS = 18_000;
// The notify call continues after the tool answers (waitUntil); this bounds it.
const NOTIFY_FETCH_TIMEOUT_MS = 120_000;

/** One entry per tool name. */
const PUBLISH_TOOL_RUNNERS = {
  publish_week: runPublishWeek,
  get_week_change_log: runGetWeekChangeLog,
  get_pending_notifications: runGetPendingNotifications,
} as const;

export type PublishToolName = keyof typeof PUBLISH_TOOL_RUNNERS;

/**
 * Deps for the publish and notification tools. The notify call forwards the
 * caller's JWT, so notify-schedule-published runs its own owner/manager
 * check: the same path as the UI publish. `tz` is the schedule zone (UTC
 * fallback), not the Chicago fallback of the other AI tools.
 */
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function publishToolDeps(supabase: any, authHeader: string, tz: string, requestStartedAt: number): PublishToolDeps { // supabase-js client
  const url = `${(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "")}/functions/v1/notify-schedule-published`;
  const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  return {
    supabase,
    tz,
    now: new Date(),
    invokeNotify: async (body) => {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: authHeader,
          apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(NOTIFY_FETCH_TIMEOUT_MS),
      });
      const text = await res.text();
      let parsed: NotifyAnswer["body"] = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { error: "The notification service returned a body that is not JSON." };
      }
      return { status: res.status, body: parsed };
    },
    waitUntil: edgeRuntime ? (p) => edgeRuntime.waitUntil(p) : undefined,
    answerBy: requestStartedAt + PUBLISH_TOOL_ANSWER_MS,
  };
}

/** Run one publish tool with its deps. The zone read uses the user client. */
export async function runPublishTool(
  toolName: PublishToolName,
  args: Record<string, unknown>,
  restaurantId: string,
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, // supabase-js client: its generic types are not available here
  authHeader: string,
  requestStartedAt: number,
) {
  const tz = await loadScheduleTimeZone(supabase, restaurantId);
  const deps = publishToolDeps(supabase, authHeader, tz, requestStartedAt);
  return PUBLISH_TOOL_RUNNERS[toolName](args, restaurantId, deps);
}
