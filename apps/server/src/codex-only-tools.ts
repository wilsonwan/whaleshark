import { isFields, type Fields } from "./codex-rpc.ts";

const own = "whaleshark";
const maxPages = 20;

// Codex 0.177.4 ignores the names filter and returns the entire feature catalogue.
// These defaults added no tools to the model request with the features below disabled.
const defaultsWithoutTools1774 = new Set<string>([
  "api_key_cyber_access_programs",
  "api_key_model_discovery",
  "auth_elicitation",
  "bedrock_setup_wizard",
  "browser_annotation_api",
  "cli_daybreak",
  "code_mode_host",
  "code_mode_host_output_truncation",
  "code_mode_interrupt",
  "collaboration_modes",
  "command_sessions_world_state",
  "compaction_image_budget",
  "concurrent_reasoning_summaries",
  "content_item_kinds",
  "daemon_auto_start",
  "daemon_updates",
  "defer_async_user_messaging",
  "defer_goal_tools",
  "deferred_tool_world_state",
  "enable_request_compression",
  "fast_mode",
  "gateway_setup_wizard",
  "gcp_setup_wizard",
  "guardian_approval",
  "guardian_include_additional_context",
  "guardian_reuse_parent_compaction",
  "hide_model_catalog_in_context",
  "in_app_browser",
  "in_app_chat",
  "in_app_dictation",
  "in_app_local_automation",
  "in_app_updates",
  "in_app_voice",
  "incremental_tools",
  "incremental_tools_legacy",
  "incremental_tools_legacy_gcp",
  "instant_interrupt",
  "item_ids",
  "mcp_connection_sharing",
  "mcp_lazy_stdio_startup",
  "mcp_oauth_refresh_coordination",
  "mcp_shared_repl_cwd",
  "mentions_v2",
  "model_catalog_in_context",
  "model_catalog_lookup",
  "omit_skill_descriptions",
  "pets",
  "pets_creation",
  "plugin_sharing",
  "prediction_preserve_parent_tools",
  "realtime_conversation",
  "reasoning_effort_override",
  "resize_all_images",
  "retain_client_tool_outputs",
  "shell_snapshot",
  "skill_mcp_dependency_install",
  "sqlite",
  "steer",
  "system_proxy_fallback",
  "terminal_resize_reflow",
  "tool_call_mcp_elicitation",
  "tool_search_always_defer_mcp_tools",
  "tui_app_server",
  "tui_workspace",
  "ultrafast_mode",
  "unbounded_connection_retries",
  "unified_exec",
  "unified_exec_tty",
  "unified_image_budget",
  "untrusted_as_tool_output",
  "workspace_dependencies",
  "worktrees",
  "write_stdin_approval",
]);

const features = [
  "shell_tool",
  "code_mode",
  "request_permissions_tool",
  "config_tools",
  "sleep_tool",
  "memories",
  "prevent_idle_sleep",
  "default_mode_request_user_input",
  "send_message_to_user_async",
  "standalone_web_search",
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
  userAgent: string,
): Promise<string | undefined> {
  const [states, servers] = await Promise.all([
    all(request, "experimentalFeature/list", { threadId: thread, names: features }),
    all(request, "mcpServerStatus/list", { threadId: thread, detail: "toolsAndAuthOnly" }),
  ]);
  const [agent] = userAgent.split(" ");
  const unfiltered = agent === "whaleshark/0.177.4";
  const required = unfiltered ? features : mustBeListed;
  if (!states || required.some((name) => !states.some((state) => state.name === name)))
    return "Codex did not say which tools are on";
  const kept = states.flatMap(({ name, enabled, defaultEnabled }) => {
    if (enabled === false) return [];
    if (
      unfiltered &&
      enabled === true &&
      defaultEnabled === true &&
      defaultsWithoutTools1774.has(String(name))
    )
      return [];
    return [String(name)];
  });
  if (kept.length) return "Codex kept tools of its own (" + kept.join(", ") + ")";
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
