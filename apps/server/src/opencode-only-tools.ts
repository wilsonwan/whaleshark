import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fields, type OpenCodeHttp } from "./opencode-http.ts";
import { registration } from "./opencode-mcp.ts";
import { onlyToolsRules, type Rule } from "./opencode-permissions.ts";

/**
 * OpenCode runs plugins and MCP servers of its configuration as soon as it opens a folder, before
 * any permission is asked, so it gets an empty configuration in place of the person's and the
 * project's. `remove` is for when its process has ended.
 */
export async function onlyToolsEnvironment(inherited: Readonly<Record<string, string>>) {
  const { OPENCODE_CONFIG: _own, ...rest } = inherited;
  const folder = await mkdtemp(join(tmpdir(), "whaleshark-opencode-"));
  return {
    env: {
      ...rest,
      OPENCODE_CONFIG_DIR: folder,
      OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        plugins: [],
        permissions: onlyToolsRules([]),
        experimental: { location_idle_timeout: false },
      }),
    },
    remove: () => rm(folder, { recursive: true, force: true }).catch(() => {}),
  };
}

const onlyBuiltIn = (reply: unknown) =>
  fields(reply) &&
  Array.isArray(reply.data) &&
  reply.data.every(
    (plugin: unknown) =>
      fields(plugin) && fields(plugin.source) && plugin.source.type === "builtin",
  );

/** Why OpenCode cannot be trusted to use only these tools, or undefined once it showed it. */
export async function onlyToolsProblem(
  http: Pick<OpenCodeHttp, "get">,
  session: string | undefined,
  rules: readonly Rule[],
): Promise<string | undefined> {
  if (!session) return "OpenCode did not open the conversation";
  const [plugins, servers, opened] = await Promise.all([
    http.get("/plugin"),
    http.get("/mcp"),
    http.get("/session/" + session),
  ]);
  if (!onlyBuiltIn(plugins)) return "OpenCode kept the plugins of its configuration";
  if (!fields(servers) || !Array.isArray(servers.data) || servers.data.length !== 1)
    return "OpenCode has other MCP servers";
  if (registration(servers, true) !== "connected")
    return "OpenCode did not connect to the reading tools";
  const data = fields(opened) ? opened.data : undefined;
  if (!fields(data) || !isDeepStrictEqual(data.permissions, rules))
    return "OpenCode did not take the rules";
  return undefined;
}
