import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { agentSetupSchema } from "@whaleshark/protocol";
import { wingetAlone, type AgentAdapter } from "../adapter.ts";
import { openCodeAdapter } from "../opencode.ts";
import { piAdapter } from "../pi.ts";
import { agents } from "../agents.ts";
import { hookSets } from "../acp-server-support.ts";
import { acpAdapter } from "../acp.ts";
import { antigravity } from "../antigravity.ts";
import { AgentEnvironments, inheritedAgentVariables } from "../agent-environment.ts";
import { TestClock } from "../test-sessions.ts";
import { nodeDownload, oldestNodeForPi } from "./pi-node.ts";
import { installEnvironment, setupEnvironment, setupOffer, setupProgram } from "./commands.ts";
import { setupAdapter } from "./test-adapter.ts";

type Data = {
  install?: { command: string | null; docs: string };
  signIn?: { args: readonly string[] };
};

function checked(setup: Data | undefined) {
  if (!setup) return true;
  const { install, signIn } = setup;
  if (!agentSetupSchema.safeParse({ install: install ?? null, signIn: null }).success) return false;
  if (install?.command) {
    const match = /^curl -fsSL (https:\/\/[a-zA-Z0-9./_-]+) \| (?:bash|sh)$/.exec(install.command);
    if (
      !match ||
      !URL.canParse(match[1]) ||
      /\b(?:sudo|su|doas|pkexec|runas)\b/i.test(install.command)
    )
      return false;
  }
  return (
    !signIn ||
    signIn.args.every(
      (arg) =>
        !arg.startsWith("-") || ["--no-browser", "--device-auth", "--device-code"].includes(arg),
    )
  );
}

test("each production row and hook uses a literal HTTPS installer and reviewed login flags", () => {
  for (const entry of [...agents, ...hookSets]) expect(checked(entry.setup), entry.id).toBe(true);
  const home = mkdtempSync(join(tmpdir(), "locate-"));
  try {
    const env = { HOME: home, PATH: home };
    const commands = [
      "claude auth login",
      "codex login --device-auth",
      "agy login --no-browser",
      "pi auth login <provider> --no-browser",
      "opencode auth login <provider>",
      "copilot login --device-code",
      "grok login --device-auth",
    ];
    expect(agents.map((a) => a.id)).toEqual([
      "claudecode",
      "codex",
      "antigravity",
      "pi",
      "opencode",
      "copilot",
      "grok",
    ]);
    for (const adapter of agents) {
      expect(setupOffer(adapter.setup!, env, "ready").signIn).toBeNull();
      expect(adapter.setup?.install?.command).toMatch(/^curl /);
    }
    for (const file of ["claude", "codex", "agy", "pi", "opencode", "copilot", "grok"])
      writeFileSync(join(home, file), "#!/bin/bash\nexit 1", { mode: 0o700 });
    expect(agents.map((a) => setupOffer(a.setup!, env, "ready").signIn?.command)).toEqual(commands);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("unsafe commands, computed addresses and credential flags fail the same check", () => {
  const docs = "https://example.org";
  const valid = "curl -fsSL https://example.org/install | sh";
  const unsafe = (data: Data) => {
    const adapter: AgentAdapter = {
      ...setupAdapter,
      setup: {
        install: data.install,
        ...(data.signIn && { signIn: { ...data.signIn, program: () => undefined } }),
      },
    };
    expect(checked(adapter.setup)).toBe(false);
  };
  for (const command of [
    ...["sudo", "su", "doas", "pkexec", "runas"].map((word) => valid + " | " + word),
    valid + " >/tmp/out",
    valid.replace("https", "http"),
    valid.replace("example.org", "$HOST"),
    "curl -fsSL $(address) | sh",
  ])
    unsafe({ install: { command, docs } });
  unsafe({ install: { command: valid, docs: "http://example.org" } });
  for (const flag of ["--print-token", "--show-credentials", "--token", "--print-access-token"])
    unsafe({ signIn: { args: [flag] } });
  expect(checked({ install: { command: null, docs } })).toBe(true);
});

test("only declared ACP setup arguments follow the locator's own arguments", () => {
  const locate = () => ({ command: "/stand/in", args: ["prefix"] });
  const hooks = { ...antigravity, setup: { signIn: { args: ["login"] } } };
  const adapter = acpAdapter(hooks, { locate });
  const params = { agent: adapter.id, action: "signIn" } as const;
  expect(setupOffer(adapter.setup!, {}, "ready")).toEqual({
    install: null,
    signIn: { command: "in prefix login", docs: null, provider: false, steps: true },
  });
  expect(setupProgram(adapter, params, {}, "ready")).toEqual({
    command: "/stand/in",
    args: ["prefix", "login"],
  });
  expect(acpAdapter({ ...hooks, setup: undefined }, { locate }).setup).toBeUndefined();
});

test("the provider is a single argument and neither displayed nor expanded commands are cut", () => {
  const params = { agent: "test", action: "signIn", provider: "0._-" + "A".repeat(60) } as const;
  const setup = {
    signIn: {
      program: () => ({ command: "/program", args: [] }),
      args: ["{provider}", "x".repeat(427)],
    },
  };
  const adapter = { ...setupAdapter, setup };
  expect(setupProgram(adapter, params, {}, "ready").args).toEqual([
    params.provider,
    "x".repeat(427),
  ]);
  setup.signIn.args[1] += "a";
  expect(() => setupProgram(adapter, params, {}, "ready")).toThrow(/cannot sign in/);
  setup.signIn.args[1] = "a".repeat(490);
  expect(() => setupOffer(setup, {}, "ready")).toThrow();
  expect(() => setupProgram(adapter, { ...params, provider: "a" }, {}, "ready")).toThrow(
    /cannot sign in/,
  );
  const install = { command: "x".repeat(501), docs: "https://example.org" };
  expect(() =>
    setupProgram(
      { ...adapter, setup: { install } },
      { agent: "test", action: "install" },
      {},
      "missing",
    ),
  ).toThrow(/cannot install/);
});

test.each([false, true])(
  "neither source hands setup an inherited secret (fallback %s)",
  async (fallback) => {
    const env = {
      PATH: "/stand",
      HOME: "/temp",
      TERM: "old",
      WHALESHARK_DATA: "private",
      WHALESHARK_SESSION: "private",
      TOOLS_TOKEN: "private",
      PASSWORD: "private",
      SESSION_ID: "private",
      BASH_ENV: "private",
      ...Object.fromEntries(inheritedAgentVariables.map((key) => [key, "private"])),
    };
    const environments = new AgentEnvironments({
      clock: new TestClock(),
      read: async () => {
        if (fallback) throw new Error("failed");
        return env;
      },
      fallback: () => env,
      log: () => {},
    });
    expect(setupEnvironment(await environments.get(), "/home/test")).toEqual({
      HOME: "/home/test",
      TERM: "xterm-256color",
      PATH: "/stand",
    });
  },
);

test.each([
  ["", ["login"]],
  ["bin/agent", ["login"]],
  ["/bin/agent", ["{provider}", "{provider}"]],
] as const)(
  "only absolute programs and one provider slot can be offered and run (%s)",
  (command, args) => {
    const setup = { signIn: { program: () => ({ command, args: [] }), args } };
    expect(setupOffer(setup, {}, "ready").signIn).toBeNull();
    expect(() =>
      setupProgram(
        { ...setupAdapter, setup },
        {
          agent: "a",
          action: "signIn",
          ...(args.length === 2 && { provider: "test" }),
        },
        {},
        "ready",
      ),
    ).toThrow(/cannot sign in/);
  },
);

test("each installer and its documentation match the vendor page", () => {
  expect(
    agents.map(({ id, setup }) => [id, setup?.install?.command, setup?.install?.docs]),
  ).toEqual([
    [
      "claudecode",
      "curl -fsSL https://claude.ai/install.sh | bash",
      "https://code.claude.com/docs/en/setup",
    ],
    [
      "codex",
      "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
      "https://developers.openai.com/codex/cli/",
    ],
    [
      "antigravity",
      "curl -fsSL https://antigravity.google/cli/install.sh | bash",
      "https://antigravity.google/docs/cli/tutorial",
    ],
    ["pi", "curl -fsSL https://pi.dev/install.sh | sh", "https://docs.pi.dev/latest/quickstart"],
    ["opencode", "curl -fsSL https://opencode.ai/v2/install | bash", "https://opencode.ai/docs"],
    [
      "copilot",
      "curl -fsSL https://gh.io/copilot-install | bash",
      "https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli",
    ],
    [
      "grok",
      "curl -fsSL https://x.ai/cli/unified/install.sh | bash",
      "https://docs.x.ai/build/overview",
    ],
  ]);
});

test("only Pi and OpenCode declare the alternative login command, with no credential argument", () => {
  const program = () => ({ command: "/bin/agent", args: [] });
  const params = { action: "signIn", provider: "studio", apiKey: true } as const;
  for (const [adapter, last] of [
    [piAdapter(program), ["--api-key"]],
    [openCodeAdapter({ locate: program }), ["--method", "key"]],
  ] as const) {
    const start = { ...params, agent: adapter.id };
    expect(setupProgram(adapter, start, {}, "ready").args).toEqual([
      "auth",
      "login",
      "studio",
      ...last,
    ]);
    expect(() => setupProgram(adapter, { ...start, action: "install" }, {}, "ready")).toThrow();
  }
  for (const adapter of agents)
    if (adapter.id !== "pi" && adapter.id !== "opencode") {
      expect(adapter.setup?.signIn?.apiKeyArgs).toBeUndefined();
      expect(() => setupProgram(adapter, { ...params, agent: adapter.id }, {}, "ready")).toThrow(
        "cannot sign in",
      );
    }
});

test("an agent that is there is updated by its own command, and that is the command shown", () => {
  const home = mkdtempSync(join(tmpdir(), "update-"));
  try {
    for (const file of ["claude", "codex", "agy", "pi", "opencode", "copilot", "grok"])
      writeFileSync(join(home, file), "#!/bin/bash\nexit 1", { mode: 0o700 });
    const env = { HOME: home, PATH: home };
    const shown = (state: "missing" | "outdated") =>
      agents.map((agent) => setupOffer(agent.setup!, env, state).install);
    expect(shown("outdated").map((install) => install?.command)).toEqual([
      "claude update",
      "codex update",
      "agy update",
      "pi update",
      "opencode upgrade",
      "copilot update",
      "grok update",
    ]);
    expect(shown("missing").every((install) => install?.command?.startsWith("curl "))).toBe(true);
    expect(shown("missing").every((install) => install?.unattended)).toBe(true);
    const claude = agents[0]!;
    const install = { agent: claude.id, action: "install" } as const;
    const update = setupProgram(claude, install, env, "outdated");
    expect(update.args.slice(-2)).toEqual([join(home, "claude"), "update"]);
    expect(update.env).toBeUndefined();
    expect(setupProgram(claude, install, env, "missing").env).toEqual({
      npm_config_prefix: "/nonexistent",
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("on Windows each agent is installed by its own command for Windows, in Windows PowerShell", () => {
  const env = { USERPROFILE: "C:\\Users\\me", PATH: "C:\\none" };
  const offers = agents.map(({ id, setup }) => [
    id,
    setupOffer(setup!, env, "missing", undefined, true).install,
  ]);
  expect(
    offers.map(([id, install]) => [id, (install as { command: string | null }).command]),
  ).toEqual([
    ["claudecode", "irm https://claude.ai/install.ps1 | iex"],
    ["codex", "irm https://chatgpt.com/codex/install.ps1 | iex"],
    ["antigravity", "irm https://antigravity.google/cli/install.ps1 | iex"],
    ["pi", "irm https://pi.dev/install.ps1 | iex"],
    ["opencode", `winget install --id Anomaly.OpenCode --exact ${wingetAlone}`],
    ["copilot", `winget install --id GitHub.Copilot --exact ${wingetAlone}`],
    ["grok", "irm https://x.ai/cli/unified/install.ps1 | iex"],
  ]);
  for (const [, install] of offers) {
    expect(install).not.toHaveProperty("preparation");
    expect(JSON.stringify(install)).not.toMatch(/curl|bash/);
  }
  for (const { id, setup } of [...agents, ...hookSets]) {
    const command = setup?.install?.windows?.command;
    if (command === undefined) continue;
    expect(command, id).toMatch(
      /^(?:irm https:\/\/[a-zA-Z0-9./_-]+\.ps1 \| iex|winget install --id [A-Za-z.]+ --exact [a-z -]+)$/,
    );
    expect(command, id).not.toMatch(/\b(?:sudo|runas|RunAs)\b/);
  }
  const codex = agents.find(({ id }) => id === "codex")!;
  const install = { agent: codex.id, action: "install" } as const;
  const program = setupProgram(codex, install, env, "missing", undefined, true);
  expect(program.command).toBe("powershell.exe");
  expect(program.args.slice(0, -1)).toEqual([
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
  ]);
  expect(program.args.at(-1)!.split("\n")).toEqual([
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "irm https://chatgpt.com/codex/install.ps1 | iex",
    "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
  ]);
  expect(program.env).toEqual({ CODEX_NON_INTERACTIVE: "1" });
  const pi = agents.find(({ id }) => id === "pi")!;
  const forPi = setupProgram(
    pi,
    { agent: pi.id, action: "install" },
    env,
    "missing",
    undefined,
    true,
  );
  expect(forPi.args.at(-1)!.split("\n").slice(2, 4)).toEqual([
    '$env:Path = "$env:USERPROFILE\\.pi\\agent\\bin;$env:Path"',
    "irm https://pi.dev/install.ps1 | iex",
  ]);
  const none: AgentAdapter = {
    ...setupAdapter,
    setup: {
      install: { command: "curl -fsSL https://example.org/i | sh", docs: "https://example.org" },
    },
  };
  expect(setupOffer(none.setup!, env, "missing", undefined, true).install).toEqual({
    command: null,
    docs: "https://example.org",
    unattended: true,
  });
  expect(() =>
    setupProgram(none, { agent: none.id, action: "install" }, env, "missing", undefined, true),
  ).toThrow();
});

test("on Windows an agent that is there is updated by its own command", () => {
  const env = { USERPROFILE: "C:\\Users\\me", PATH: "C:\\none" };
  const claude = agents[0]!;
  const found = { command: "C:\\Users\\it's me\\.local\\bin\\claude.exe", args: [] };
  expect(setupOffer(claude.setup!, env, "outdated", found, true).install?.command).toBe(
    "claude update",
  );
  const program = setupProgram(
    claude,
    { agent: claude.id, action: "install" },
    env,
    "outdated",
    found,
    true,
  );
  expect(program.args.at(-1)!.split("\n")[2]).toBe(
    "& 'C:\\Users\\it''s me\\.local\\bin\\claude.exe' 'update'",
  );
  expect(program.env).toBeUndefined();
});

test("on Windows an install names no Unix shell", () => {
  expect(installEnvironment({ PATH: "C:\\none" }, "C:\\Users\\me", {}, true)).not.toHaveProperty(
    "SHELL",
  );
});

test("only Pi says what comes before its command, for an install and an update", () => {
  const home = mkdtempSync(join(tmpdir(), "before-"));
  try {
    writeFileSync(join(home, "pi"), "#!/bin/bash\nexit 1", { mode: 0o700 });
    const env = { HOME: home, PATH: home };
    const words = `First gets Node.js ${nodeDownload.version} from nodejs.org, only for Pi, if this computer has no Node.js ${oldestNodeForPi.join(".")} or newer with npm.`;
    for (const state of ["missing", "outdated"] as const)
      expect(
        agents
          .map(({ id, setup }) => [id, setupOffer(setup!, env, state).install?.preparation])
          .filter(([, preparation]) => preparation !== undefined),
      ).toEqual([["pi", words]]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("each adapter with a script before its command has words for it", () => {
  for (const { id, setup } of [...agents, ...hookSets])
    expect(!!setup?.install?.preparation, id).toBe(!!setup?.install?.before);
});

test("an install has no program that asks for a password and keeps the agent's own switches", () => {
  const env = { PATH: "/bin", SUDO_ASKPASS: "/ask", SSH_ASKPASS: "/ask", GIT_ASKPASS: "/ask" };
  const own = agents.find(({ id }) => id === "codex")!.setup!.install!.env;
  expect(installEnvironment({ ...env, SHELL: "/bin/fish" }, "/home/test", own)).toEqual({
    HOME: "/home/test",
    PATH: "/bin",
    SHELL: "/bin/fish",
    TERM: "dumb",
    NO_COLOR: "1",
    GIT_TERMINAL_PROMPT: "0",
    CODEX_NON_INTERACTIVE: "1",
  });
  expect(installEnvironment(env, "/home/test").SHELL).toBe("/bin/sh");
});
