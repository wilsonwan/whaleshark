import { isFields, type Fields } from "./codex-rpc.ts";

const own = "whaleshark";
const maxPages = 20;

/**
 * The features that give Codex tools of its own, run the person's hooks or load their plugins.
 * `unified_exec` is not one: it only picks how `shell_tool` runs a command, and Codex 0.180.0
 * reports it as on whatever a thread asks for.
 */
const features = [
  "shell_tool",
  "hooks",
  "plugins",
  "remote_plugin",
  "apps",
  "multi_agent",
  "multi_agent_v2",
  "image_generation",
  "goals",
  "tool_suggest",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "computer_use",
  "view_image",
];
const mustBeListed = ["shell_tool", "hooks", "plugins", "apps", "multi_agent"];

/** The thread's configuration, or undefined when Codex's own cannot be read. */
export function onlyToolsConfig(
  answer: Fields | undefined,
  tools: { mcp_servers: Fields } | undefined,
): Fields | undefined {
  if (!tools || !isFields(answer?.config)) return undefined;
  const configured = answer.config.mcp_servers ?? {};
  if (!isFields(configured)) return undefined;
  return {
    ...Object.fromEntries(features.map((name) => ["features." + name, false])),
    web_search: "disabled",
    "agents.enabled": false,
    mcp_servers: {
      ...Object.fromEntries(Object.keys(configured).map((name) => [name, { enabled: false }])),
      ...tools.mcp_servers,
    },
  };
}

async function all(
  request: (method: string, params: Fields) => Promise<unknown>,
  method: string,
  params: Fields,
): Promise<Fields[] | undefined> {
  const rows: Fields[] = [];
  let cursor: unknown;
  for (let page = 0; page < maxPages; page++) {
    const answer = await request(method, { ...params, ...(cursor != null && { cursor }) });
    if (!isFields(answer) || !Array.isArray(answer.data)) return undefined;
    for (const row of answer.data as unknown[]) {
      if (!isFields(row) || typeof row.name !== "string") return undefined;
      rows.push(row);
    }
    cursor = answer.nextCursor;
    if (cursor == null) return rows;
  }
  return undefined;
}

/** Why Codex cannot be trusted to use only these tools, or undefined once it showed it. */
export async function onlyToolsProblem(
  request: (method: string, params: Fields) => Promise<unknown>,
  thread: string,
  names: readonly string[],
): Promise<string | undefined> {
  const [states, servers] = await Promise.all([
    all(request, "experimentalFeature/list", { threadId: thread, names: features }),
    all(request, "mcpServerStatus/list", { threadId: thread, detail: "toolsAndAuthOnly" }),
  ]);
  if (!states || mustBeListed.some((name) => !states.some((state) => state.name === name)))
    return "Codex did not say which tools are on";
  if (states.some((state) => state.enabled !== false)) return "Codex kept tools of its own";
  if (!servers) return "Codex did not list its MCP servers";
  for (const server of servers) {
    if (server.name === own) continue;
    if (server.runtimeStatus !== "disabled") return "Codex kept another MCP server";
  }
  const reading = servers.filter((server) => server.name === own);
  const [server] = reading;
  const tools = isFields(server?.tools) ? Object.keys(server.tools) : [];
  if (
    reading.length !== 1 ||
    server?.runtimeStatus !== "connected" ||
    tools.length !== names.length ||
    !tools.every((name) => names.includes(name))
  )
    return "Codex did not connect to the reading tools";
  return undefined;
}
