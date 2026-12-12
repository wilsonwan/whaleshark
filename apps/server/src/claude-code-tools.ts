import type { CanUseTool, Options } from "@anthropic-ai/claude-agent-sdk";
import type { AdapterTools } from "./adapter.ts";

const prefix = "mcp__whaleshark__";

export function toolOptions(
  tools: AdapterTools,
): Pick<Options, "mcpServers" | "mcpServersDelivery"> {
  return {
    mcpServersDelivery: "initialize",
    mcpServers: {
      whaleshark: {
        type: "http",
        url: tools.url,
        headers: { Authorization: `Bearer ${tools.token}` },
        alwaysLoad: true,
        timeout: 24 * 60 * 60 * 1000,
      },
    },
  };
}

export function preAllowed(
  tools: AdapterTools | undefined,
  name: string,
  server: Parameters<CanUseTool>[2]["mcpServer"],
): boolean {
  return (
    tools !== undefined &&
    server?.name === "whaleshark" &&
    server.source === "dynamic" &&
    name.startsWith(prefix) &&
    tools.preAllowed.includes(name.slice(prefix.length))
  );
}

export function toolFailure(applied: boolean | undefined, servers: unknown): string | undefined {
  if (applied !== true) return "servers not applied";
  const server = Array.isArray(servers)
    ? servers.find((entry) => entry?.name === "whaleshark")
    : undefined;
  if (!server) return "server missing";
  if (server.status === "failed" || server.status === "needs-auth") return server.status;
  if (server.source === "user") return "a server from the user configuration took its place";
  if (server.source !== "dynamic") return "the server did not come from Whaleshark";
  return undefined;
}

// SDK 0.3.339 ends the session before the first prompt if initialize omits this flag,
// although SDKControlInitializeResponse defines absence as not applied.
export function initializationLine(message: unknown, line: string): string {
  if (
    typeof message !== "object" ||
    message === null ||
    !("type" in message) ||
    message.type !== "control_response"
  )
    return line;
  const { response } = message as {
    response?: { subtype?: unknown; response?: Record<string, unknown> };
  };
  const result = response?.response;
  if (
    response?.subtype !== "success" ||
    typeof result?.output_style !== "string" ||
    !Array.isArray(result.models) ||
    result.mcp_servers_applied !== undefined
  )
    return line;
  result.mcp_servers_applied = false;
  try {
    return JSON.stringify(message);
  } catch {
    return line;
  }
}
