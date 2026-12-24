import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { OnlyToolsError, type AgentAdapter } from "./adapter.ts";
import { claudeCodeAdapter } from "./claude-code.ts";
import {
  onlyToolsOptions,
  onlyToolsProblem as claudeCodeProblem,
} from "./claude-code-only-tools.ts";
import { plainText } from "./clean-text.ts";
import { codexAdapter } from "./codex.ts";
import { onlyToolsConfig, onlyToolsProblem as codexProblem } from "./codex-only-tools.ts";
import { openCodeAdapter } from "./opencode.ts";
import {
  onlyToolsEnvironment,
  onlyToolsProblem as openCodeProblem,
} from "./opencode-only-tools.ts";
import { onlyToolsRules } from "./opencode-permissions.ts";
import { holdTo } from "./pi-extension.ts";
import { piAdapter } from "./pi.ts";
import { piArguments } from "./pi-program.ts";
import { home, useSessionServers } from "./test-session-server.ts";
import {
  codexStandIn,
  codexStandInVersion,
  openCodeStandIn,
  piStandIn,
  standIn,
  standInVersion,
} from "./test-setups.ts";
import { systemSessionClock } from "./timeline.ts";

useSessionServers();

const names = ["read_file", "show_changes"];

describe("Claude Code", () => {
  const listed = names.map((name) => ({ name }));
  const own = { name: "whaleshark", source: "dynamic", status: "connected", tools: listed };
  const taken = { hooks_applied: true, mcp_servers_applied: true };
  const problem = (init: object, servers: unknown) =>
    claudeCodeProblem(
      {
        initializationResult: async () => init as never,
        mcpServerStatus: async () => servers as never,
      },
      names,
      systemSessionClock,
    );

  test("is asked for every call and lets only the given tools through", async () => {
    const { options, settings, extraArgs } = onlyToolsOptions(names);
    expect(options).toMatchObject({
      permissionMode: "dontAsk",
      allowDangerouslySkipPermissions: false,
      permissionPrompts: "none",
      strictMcpConfig: true,
      managedSettings: { allowManagedPermissionRulesOnly: true },
    });
    expect(settings).toEqual({ disableAllHooks: true });
    expect(extraArgs).toEqual({ "no-chrome": null });
    const [matcher] = options.hooks!.PreToolUse!;
    expect(matcher!.matcher).toBeUndefined();
    expect(matcher!.onFailure).toBe("block");
    const decide = async (tool_name: string) => {
      const output = await matcher!.hooks[0]!(
        { hook_event_name: "PreToolUse", tool_name } as never,
        undefined,
        { signal: new AbortController().signal },
      );
      return (output as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput
        .permissionDecision;
    };
    expect(await decide("mcp__whaleshark__read_file")).toBe("allow");
    for (const tool of ["Bash", "Write", "Read", "Agent", "mcp__whaleshark__start_session"])
      expect(await decide(tool)).toBe("deny");
  });

  test("is trusted once it took the check and lists only the given tools", async () => {
    expect(await problem(taken, [own])).toBeUndefined();
  });

  test.each([
    ["does not say it took the check", { mcp_servers_applied: true }, [own]],
    ["did not take the check", { ...taken, hooks_applied: false }, [own]],
    ["does not say it took the server", { hooks_applied: true }, [own]],
    ["gives no list", taken, undefined],
    ["has no server", taken, []],
    ["has another server", taken, [own, { name: "browser", source: "sdk", status: "connected" }]],
    ["has the person's server of the same name", taken, [{ ...own, source: "user" }]],
    ["lists no tools", taken, [{ ...own, tools: undefined }]],
    ["lists another tool", taken, [{ ...own, tools: [...listed, { name: "write" }] }]],
    ["could not connect", taken, [{ ...own, status: "failed" }]],
  ])("is not trusted when it %s", async (_, init, servers) => {
    expect(await problem(init, servers)).toMatch(/^Claude Code /);
  });
});

describe("Codex", () => {
  const off = ["shell_tool", "hooks", "plugins", "apps", "multi_agent", "goals"].map((name) => ({
    name,
    enabled: false,
  }));
  const own = {
    name: "whaleshark",
    runtimeStatus: "connected",
    tools: Object.fromEntries(names.map((name) => [name, {}])),
  };
  const notes = { name: "notes", runtimeStatus: "disabled", tools: {} };
  const problem = (features: unknown, servers: unknown) =>
    codexProblem(
      async (method) => (method === "mcpServerStatus/list" ? servers : features),
      "thread",
      names,
    );

  test("gets every server it has configured turned off, beside its own tools", () => {
    const whaleshark = { url: "http://127.0.0.1:1/mcp" };
    const config = onlyToolsConfig(
      { config: { mcp_servers: { notes: {}, "with.dot": {} } } },
      { mcp_servers: { whaleshark } },
    );
    expect(config).toMatchObject({
      "features.shell_tool": false,
      "features.hooks": false,
      "features.plugins": false,
      "features.apps": false,
      web_search: "disabled",
      "agents.enabled": false,
      mcp_servers: {
        notes: { enabled: false },
        "with.dot": { enabled: false },
        whaleshark,
      },
    });
    expect(onlyToolsConfig(undefined, { mcp_servers: { whaleshark } })).toBeUndefined();
    expect(onlyToolsConfig({ config: {} }, undefined)).toBeUndefined();
  });

  test("is trusted once it lists its own tools as off and only the given ones", async () => {
    expect(await problem({ data: off }, { data: [notes, own] })).toBeUndefined();
  });

  test("is read to the last page of its servers", async () => {
    const pages: Record<string, unknown> = {
      first: { data: [own], nextCursor: "next" },
      next: { data: [{ ...notes, runtimeStatus: "connected" }], nextCursor: null },
    };
    const found = await codexProblem(
      async (method, params) =>
        method === "mcpServerStatus/list"
          ? pages[(params.cursor as string | undefined) ?? "first"]
          : { data: off },
      "thread",
      names,
    );
    expect(found).toBe("Codex kept another MCP server");
  });

  test.each([
    ["does not list its features", {}, { data: [own] }],
    ["leaves the shell out", { data: off.slice(1) }, { data: [own] }],
    [
      "keeps the shell",
      { data: [{ name: "shell_tool", enabled: true }, ...off.slice(1)] },
      { data: [own] },
    ],
    ["does not list its servers", { data: off }, undefined],
    [
      "keeps another server",
      { data: off },
      { data: [own, { ...notes, runtimeStatus: "connected" }] },
    ],
    ["does not say what another server does", { data: off }, { data: [own, { name: "notes" }] }],
    ["has no tools", { data: off }, { data: [notes] }],
    [
      "lists other tools",
      { data: off },
      { data: [{ ...own, tools: { ...own.tools, write: {} } }] },
    ],
  ])("is not trusted when it %s", async (_, features, servers) => {
    expect(await problem(features, servers)).toMatch(/^Codex /);
  });
});

describe("OpenCode", () => {
  const rules = onlyToolsRules(names.map((name) => "whaleshark_" + name));
  const builtIn = { id: "opencode.plan", source: { type: "builtin" } };
  const own = { name: "whaleshark", status: { status: "connected" } };
  const good = {
    "/plugin": { data: [builtIn] },
    "/mcp": { data: [own] },
    "/session/ses_a": { data: { permissions: rules } },
  };
  const problem = (answers: Record<string, unknown>) =>
    openCodeProblem({ get: async (path) => answers[path] }, "ses_a", rules);

  test("starts without the person's and the project's configuration", async () => {
    const { env, remove } = await onlyToolsEnvironment({
      OPENCODE_CONFIG: "/own/opencode.json",
      OPENCODE_API_KEY: "kept",
    });
    expect(env).toMatchObject({ OPENCODE_API_KEY: "kept", OPENCODE_CONFIG_PROJECT_DISABLE: "1" });
    expect(env).not.toHaveProperty("OPENCODE_CONFIG");
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).toMatchObject({
      plugins: [],
      permissions: [{ action: "*", resource: "*", effect: "deny" }],
    });
    await remove();
  });

  test("is trusted once it shows no plugin, no other server and the rules", async () => {
    expect(await problem(good)).toBeUndefined();
  });

  test.each([
    ["does not list its plugins", { ...good, "/plugin": {} }],
    ["has a plugin", { ...good, "/plugin": { data: [{ id: "x", source: { type: "file" } }] } }],
    [
      "has another server",
      { ...good, "/mcp": { data: [own, { name: "notes", status: { status: "connected" } }] } },
    ],
    ["has no server", { ...good, "/mcp": { data: [] } }],
    ["did not take the rules", { ...good, "/session/ses_a": { data: { permissions: [] } } }],
    ["does not say its rules", { ...good, "/session/ses_a": { data: {} } }],
  ])("is not trusted when it %s", async (_, answers) => {
    expect(await problem(answers)).toMatch(/^OpenCode /);
  });
});

describe("Pi", () => {
  function hold(active: () => string[]) {
    const answers: string[] = [];
    let check!: (call: { toolName: string }) => unknown;
    holdTo({ getActiveTools: active, on: (_, handler) => (check = handler) }, names, (reply) =>
      answers.push(reply),
    );
    return { answers, check: (toolName: string) => check({ toolName }) };
  }
  const tools = names.map((name) => "mcp__whaleshark__" + name);

  test("starts with no extension of the person and only the given tools", () => {
    const args = piArguments({
      trusted: true,
      reference: undefined,
      env: { HOME: home },
      onlyTools: true,
    });
    expect(args.join(" ")).toContain(
      "--no-extensions --extension builtin:mcp --tools mcp__whaleshark__*",
    );
  });

  test("blocks every other call and answers once the tools are there", async () => {
    let active: string[] = [];
    const pi = hold(() => active);
    expect(pi.check("mcp__whaleshark__read_file")).toBeUndefined();
    expect(pi.check("bash")).toMatchObject({ block: true });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(pi.answers).toEqual([]);
    active = tools;
    await vi.waitFor(() => expect(pi.answers).toEqual(["1"]));
  });

  test("says no when it has another tool", async () => {
    const pi = hold(() => [...tools, "bash"]);
    await vi.waitFor(() => expect(pi.answers).toEqual(["0"]));
  });
});

test.each<[string, () => AgentAdapter]>([
  ["Claude Code", () => claudeCodeAdapter({ locate: () => standIn(standInVersion) })],
  ["Codex", () => codexAdapter({ locate: () => codexStandIn(codexStandInVersion) })],
  ["OpenCode", () => openCodeAdapter({ locate: () => openCodeStandIn() })],
  ["Pi", () => piAdapter(() => piStandIn(undefined, 0, "tools-refused"))],
])("%s does not start when it shows nothing", async (name, adapter) => {
  const folder = join(home, "project");
  mkdirSync(folder, { recursive: true });
  const opening = adapter().open({
    clean: plainText,
    sessionId: "s1",
    folder,
    mode: "ask",
    model: null,
    thinkingLevel: null,
    trusted: true,
    reference: undefined,
    onlyTools: true,
    tools: {
      url: "http://127.0.0.1:1/mcp",
      token: "a".repeat(43),
      preAllowed: names,
      servers: [],
    },
    report() {},
    drop() {},
    rawLog() {},
    log() {},
    env: { PATH: process.env.PATH ?? "", HOME: home },
    processes: { add() {}, remove() {} },
  });
  await expect(opening).rejects.toThrow(OnlyToolsError);
  await expect(opening).rejects.toThrow(`Whaleshark could not make sure that ${name} only reads`);
});
