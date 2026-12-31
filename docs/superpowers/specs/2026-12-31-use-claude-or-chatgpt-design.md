# Use Claude or ChatGPT: design

Date: 2026-12-31. The owner approved the three changes in one pull request.

## Problem

1. The app has its own chat, the Chef Assistant. The owner stops it.
2. The connector for Claude and ChatGPT does the same work, but the steps are hard to find.
3. The connector reports line items as transactions. An order with three items counts as three.

## Part 1: delete the Chef Assistant

Delete the client, the edge function `ai-chat-stream`, the tests, `docs/AI_CHAT.md` and the help article.
Delete a shared file only when nothing else imports it:

| File | Importer on main | Decision |
|------|------------------|----------|
| `src/lib/anySignal.ts` | `src/hooks/useAiChat.tsx:4` only | delete |
| `_shared/aiWriteTools.ts` | `src/hooks/useAiChat.tsx:5` and tests | delete; `WRITE_TOOLS` in `tools-registry.ts` stays |
| `mermaid` (npm) | `src/components/ChatMessage.tsx:5` only | delete |
| `react-markdown`, `remark-gfm` | `src/pages/Help/HelpArticle.tsx:3` | keep |
| `_shared/openrouter-queue.ts` | `ai-execute-tool/index.ts:49` | keep |
| `ai-execute-tool`, `tools-registry.ts`, `mcp` | the connector | keep |

- The plan feature `ai_assistant` and the capability `view:ai_assistant` have no reader after the delete
  (`src/components/ai-chat/AiChatPanel.tsx:48` was the only one). Delete them from the TypeScript code.
- The SQL functions `has_subscription_feature` and `user_has_capability` keep their branch. No migration deletes data.
- The tables `ai_chat_sessions` and `ai_chat_messages` stay, with their pgTAP file.
- The `reports` area has no manage level in the TypeScript code now (`src/lib/permissions/areaData.ts`). `area_catalog` in SQL keeps it, but no capability uses it.
- `getModel` and two more functions of `_shared/model-router.ts` had no other caller. Delete them.
- `get_ai_insights` and `navigate` stay in `ai-execute-tool`. The connector does not offer them (`_shared/mcpHandler.ts:49`). A later change can delete them.
- The connector has no plan gate today. The Pro plan list loses "AI Assistant". Nothing takes its place. The owner decides that.

## Part 2: the page

- Route `/connect-ai`, title "Use Claude or ChatGPT". Lazy, inside `ProtectedRoute`.
- The menu item is in Main, after Integrations. The menus of the built-in collaborators have it in Settings. A custom role gets it in Main. The My Work view does not have it.
- Access: `isConnectorRole` (`supabase/functions/_shared/connectorRoles.ts`). Staff and kiosk do not see it, and the URL
  sends them away (`StaffRoleChecker` in `src/App.tsx`).
- `collaborator_tax_preparer` passes `isConnectorRole`, but `canUseTool` permits only `navigate`, and the
  connector does not offer `navigate`. The page would be of no use, so the menu and the allow-list leave it out.
- A custom collaborator role gets the page through `UNIVERSAL_PATHS`, because the connector accepts each such role.
- Sections: the address with a copy button; the steps (one tab for Claude, one for ChatGPT); the first questions;
  what it can read and change; how to disconnect.
- The page shows the list of connected apps with Revoke. A built-in collaborator cannot open Integrations (`COLLABORATOR_ROUTES` in `src/App.tsx`), so the list must be here too.
  `ConnectedAppsCard` splits into `ConnectorAddress` and `ConnectedAppsList`. Both screens use them.
- The lists show only the lines that the role can use. A unit test maps each connector tool to one line, so a new tool fails the test.

### Sources of the steps (read on 2026-12-31)

| Product | Source | Fact |
|---------|--------|------|
| Claude | support.claude.com article 11175166 | `+ Add`, then `Add custom connector`. Team and Enterprise: an owner adds it in Organization settings > Connectors, and each member selects `Connect`. The Free plan permits one custom connector. |
| Claude | support.claude.com article 11176164 | `Add`, then `Custom`, then `Web`. In a chat: `+`, then `Connectors`. |
| ChatGPT | help.openai.com article 12584461 | "You don’t need to turn on Developer Mode first." `Plugins`, the plus button, `Add custom MCP server`, `I understand and want to continue`, `Create as a plugin`. Business and Enterprise/Edu. Web only. |
| ChatGPT | developers.openai.com/api/docs/guides/developer-mode | Install the plugin, then type `@` in the prompt box. |
| ChatGPT | help.openai.com article 11487775 | "Users can disconnect apps from Settings > Plugins." |

- The two Claude articles use different button names. The page gives both.
- The two sources do not say if ChatGPT Free, Go, Plus or Pro can add a custom server. The page says that.
- The Supabase OAuth server has a `registration_endpoint` and no `client_id_metadata_document_supported`.
  So the OAuth client choice is automatic registration.
- Nobody did the steps in a real Claude or ChatGPT account in this work.

## Part 3: the order count

`get_daily_sales_totals` returns `COUNT(*)` of sale rows (`20260214100000_ai_operator.sql:678`), and `get_kpis` and
`get_sales_summary` count rows of `unified_sales` (`ai-execute-tool/index.ts`, `executeGetKpis`, `executeGetSalesSummary`).

- A new migration adds two OUT columns. `transaction_count` stays, because `src/hooks/useBreakEvenAnalysis.tsx:38` and
  `_shared/schedulingContextLabor.ts` read it.
  - `order_count`: `COUNT(DISTINCT (pos_system, external_order_id))`. The Sales Trends panel uses the same rule
    (`20260720010000_get_sales_trends.sql:116`). `external_order_id` is NOT NULL.
  - `line_item_count`: `COUNT(DISTINCT COALESCE(parent_sale_id, id))`. A sale that a user split into categories is one line.
- All three tools read this one function. So they give the same two counts for the same period.
- Pull request 925 used a second query for "items sold". That count had a different rule from the daily tool. This design does not copy it.
- The name is `line_item_count`, not "items sold". A line with a quantity of 3 is one line. `get_item_sales` gives quantities.
- The result names change: `order_count`, `line_item_count`, `average_order_value`. The old names go away, because they were wrong.
  Claude and ChatGPT read the result text, and no code reads it.
- The function is `SECURITY INVOKER`. RLS stays the gate. The migration takes EXECUTE from `PUBLIC` and `anon`.
- The function has no `SET search_path`, and it uses full table names. With `SET`, the planner cannot inline the function.
  Measured on local Supabase as `authenticated`, one year with 150,000 sale rows:

  | Form | Time |
  |------|------|
  | main (no order count) | 178 ms |
  | new, with `SET search_path` | 1000 ms |
  | new, without `SET` | 600 ms |

  One month (12,330 rows) takes 82 ms. On main it takes 47 ms.
- `DROP FUNCTION` and `CREATE FUNCTION` are in one transaction. The deploy applies migrations before functions
  (`.github/workflows/deploy-supabase.yml`).

### Known limits

- A typed sale, or a file with no order column, has one order id for each line. It counts as one order for each line.
- A Focus daily report has one order id for each day (`20260627150000_focus_sync_hardening.sql:103`). It counts as one order.
- The Sales Trends panel has the same two limits. The tool descriptions name them.
- `average_order_value` is net sales divided by `order_count`. Net sales leaves out a liability category, such as gift cards.
- A Focus "Register correction" row adds one line and no order.
- `comparison` compares a part of a month with a full month, as on main. The result now gives the previous dates.

TLA+: not applicable (no concurrent writers).

## Tests

- pgTAP: one order with three items counts as one order; a split sale is one order and one line; two POS systems with the same id are two orders.
- Unit: the formatters, the wiring, the tool catalog, the page, the menu, the absence of the assistant.
- E2E: the page for an owner, a chef collaborator, and staff. A second spec calls `ai-execute-tool` and `mcp` over HTTP
  with one order of three items.
