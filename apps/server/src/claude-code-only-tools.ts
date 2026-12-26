import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import type { SessionClock } from "./timeline.ts";

const prefix = "mcp__whaleshark__";
const connectTimeoutMs = 20_000;
const connectPollMs = 50;

export const onlyToolsMode = "dontAsk";

/**
 * Claude Code asks the `PreToolUse` hook before every call, its own tools and those of subagents
 * included, and blocks the call when the hook does not answer. Side chats and quick replies
 * keep the built-ins listed to match the prompt cached by the model provider.
 */
export function onlyToolsOptions(names: readonly string[]) {
  const allowed = new Set([
    ...(names.length ? ["ToolSearch"] : []),
    ...names.map((name) => prefix + name),
  ]);
  return {
    options: {
      permissionMode: onlyToolsMode,
      allowDangerouslySkipPermissions: false,
      permissionPrompts: "none",
      askWhenAutoModeCannotCheck: false,
      strictMcpConfig: true,
      managedSettings: { allowManagedPermissionRulesOnly: true },
      hooks: {
        PreToolUse: [
          {
            onFailure: "block",
            hooks: [
              (input) =>
                Promise.resolve({
                  hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision:
                      input.hook_event_name === "PreToolUse" && allowed.has(input.tool_name)
                        ? "allow"
                        : "deny",
                    permissionDecisionReason:
                      "Only reading is possible here, with the tools of whaleshark.",
                  },
                }),
            ],
          },
        ],
      },
    } satisfies Options as Options,
    settings: { disableAllHooks: true },
    extraArgs: { "no-chrome": null },
  };
}

/** Why Claude Code cannot be trusted to use only these tools, or undefined once it showed it. */
export async function onlyToolsProblem(
  query: Pick<Query, "initializationResult" | "mcpServerStatus">,
  names: readonly string[],
  clock: SessionClock,
): Promise<string | undefined> {
  const init = await query.initializationResult();
  if (init.hooks_applied !== true) return "Claude Code did not take the check of its tools";
  if (init.mcp_servers_applied !== true) return "Claude Code did not take the reading tools";
  const deadline = clock.now() + connectTimeoutMs;
  for (;;) {
    const servers: unknown = await query.mcpServerStatus();
    if (!Array.isArray(servers)) return "Claude Code did not list its MCP servers";
    const list = servers as Awaited<ReturnType<Query["mcpServerStatus"]>>;
    const [server] = list;
    if (list.length !== 1 || server?.name !== "whaleshark" || server.source !== "dynamic")
      return "Claude Code has other MCP servers";
    if (server.status === "connected") {
      const tools = server.tools?.map((tool) => tool.name) ?? [];
      return tools.length === names.length && tools.every((name) => names.includes(name))
        ? undefined
        : "Claude Code did not list the reading tools";
    }
    if (server.status !== "pending" || clock.now() >= deadline)
      return "Claude Code did not connect to the reading tools";
    await new Promise<void>((resolve) => clock.setTimeout(resolve, connectPollMs));
  }
}
