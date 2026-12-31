// Roles that can use the Claude connector (MCP). Shared by the mcp edge
// function, the consent page and the /connect-ai page, so they cannot disagree.
//
// Staff and kiosk are refused, because canUseTool gives the basic tools,
// get_kpis included, to every role. The page "Use Claude or ChatGPT"
// (/connect-ai) uses the same rule.

export const CONNECTOR_EXCLUDED_ROLES: ReadonlySet<string> = new Set(['staff', 'kiosk']);

export function isConnectorRole(role: unknown): role is string {
  return typeof role === 'string' && role.length > 0 && !CONNECTOR_EXCLUDED_ROLES.has(role);
}
