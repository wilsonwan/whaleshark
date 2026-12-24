import { afterEach, beforeEach } from "vite-plus/test";
import { httpDocs } from "../mcp/http-docs.ts";
import type { ProtocolClient } from "../test-support.ts";

export const lampId = "11111111-0000-4000-8000-000000000000";
export const opened = "WHALESHARK-HUB 1 open\n";
export const key = "a-key-of-the-hub-only";

/** The MCP server of the running test. The binding changes at every test. */
export let docs: Awaited<ReturnType<typeof httpDocs>>;

export function registerDocsHooks(): void {
  beforeEach(async () => void (docs = await httpDocs()));
  afterEach(() => docs.close());
}

export async function addDocs(app: ProtocolClient, computers: string[] | null): Promise<string> {
  const { server } = await app.client.call("hub.mcpAdd", {
    name: "tickets",
    enabled: true,
    transport: {
      kind: "http",
      url: docs.url,
      headers: {},
      auth: "none",
      secretHeaders: ["Authorization"],
    },
    computers,
  });
  await app.client.call("mcp.setSecret", {
    id: server.id,
    kind: "header",
    name: "Authorization",
    value: key,
  });
  return server.id;
}

export const call = (id: number, server: string) =>
  `${JSON.stringify({ do: "call", id, session: 1, server, tool: "show_message", arguments: {} })}\n`;
