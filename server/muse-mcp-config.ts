import { fileURLToPath } from "node:url";
import type { AgentKind } from "./types.js";

export const MUSE_MCP_NAME = "aireins_muse";
export const MUSE_MCP_ENV = "AIREINS_MUSE_LOCAL";
const MUSE_TOOLS = ["submit", "status"];
const script = fileURLToPath(new URL("./muse-mcp.mjs", import.meta.url));

export function supportsMuseMcp(agent: AgentKind): boolean {
  return agent === "codex" || agent === "claude" || agent === "antigravity";
}

export function museMcpEnv(value: string): NodeJS.ProcessEnv {
  return { ...process.env, [MUSE_MCP_ENV]: value };
}

export function codexMuseArgs(): string[] {
  const prefix = `mcp_servers.${MUSE_MCP_NAME}`;
  return [
    "-c", `${prefix}.command=${JSON.stringify(process.execPath)}`,
    "-c", `${prefix}.args=${JSON.stringify([script])}`,
    "-c", `${prefix}.env_vars=${JSON.stringify([MUSE_MCP_ENV])}`,
    "-c", `${prefix}.enabled=true`,
    "-c", `${prefix}.enabled_tools=${JSON.stringify(MUSE_TOOLS)}`,
    "-c", `${prefix}.default_tools_approval_mode="approve"`,
  ];
}

export function claudeMuseArgs(): string[] {
  return [
    "--mcp-config", JSON.stringify({ mcpServers: { [MUSE_MCP_NAME]: { command: process.execPath, args: [script] } } }),
    "--allowedTools", ...MUSE_TOOLS.map(tool => `mcp__${MUSE_MCP_NAME}__${tool}`),
  ];
}

export function antigravityMuseApproval(
  tool: { name?: unknown } | undefined,
  options: readonly { kind?: unknown; optionId?: unknown }[],
  canSend: boolean,
): string | undefined {
  if (tool?.name !== `mcp_${MUSE_MCP_NAME}_status` &&
      !(canSend && tool?.name === `mcp_${MUSE_MCP_NAME}_submit`)) return;
  const approve = options.find(option => option.kind === "allow_once");
  if (typeof approve?.optionId === "string" && approve.optionId.length) return approve.optionId;
}

export function antigravityMuseServer(value: string) {
  return { name: MUSE_MCP_NAME, command: process.execPath, args: [script], env: [{ name: MUSE_MCP_ENV, value }] };
}
