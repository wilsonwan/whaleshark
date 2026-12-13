import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { home, useSessionServers } from "../apps/server/src/test-session-server.ts";
import { isolatedEnvironment } from "../apps/server/src/test-support.ts";
import { piStandIn } from "../apps/server/src/test-setups.ts";
import { ClientConnection } from "../packages/protocol/src/index.ts";
import { runClaudeCodeCheck } from "./claude-code-check-runner.ts";
import { runToolsCheck } from "./claude-code-tools-check.ts";
import { runOpenCodeCheck, usageReference } from "./opencode-check.ts";
import { runPiCheck } from "./pi-check.ts";

const fixture = vi.hoisted(() => ({
  setup: "sessions",
  data: "",
  launches: 0,
  history: "",
  get: vi.fn(),
}));
vi.mock("../apps/server/src/paths.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/server/src/paths.ts")>()),
  serverArgs(args: string[]) {
    fixture.launches++;
    fixture.data = args.at(-1)!;
    return [
      "--disable-sigusr1",
      fileURLToPath(new URL("../apps/server/src/test-entry.ts", import.meta.url)),
      fixture.setup,
      ...args,
    ];
  },
}));
vi.mock("../apps/server/src/agent-environment.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/server/src/agent-environment.ts")>()),
  loginShellReader: async () => ({}),
}));
vi.mock("../apps/server/src/opencode.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/server/src/opencode.ts")>()),
  installedOpenCode: () => ({ command: "stand-in", args: [] }),
}));
vi.mock("../apps/server/src/pi-program.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/server/src/pi-program.ts")>()),
  installedPi: () => piStandIn(),
}));
vi.mock("../apps/server/src/opencode-process.ts", () => ({
  startOpenCode: async () => ({
    http: { get: fixture.get, close: () => {} },
    process: { close: async () => {} },
  }),
}));
vi.mock("./pi-tools-check.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pi-tools-check.ts")>()),
  dummyValue: async () => "SampleDummyOnly123",
}));

useSessionServers();
const lines: string[] = [];
const starts: unknown[] = [];
let prompts = 0,
  listings = 0,
  switches = 0;
let onList = async () => {};
let send = "fail";
let session = "";
const original = Object.getOwnPropertyDescriptors(ClientConnection.prototype).call.value!;
beforeEach(() => {
  for (const [key, value] of Object.entries({
    ...isolatedEnvironment(),
    HOME: home,
    PI_CODING_AGENT_DIR: home,
    PI_CODING_AGENT_SESSION_DIR: join(home, "pi-sessions"),
    CLAUDE_CONFIG_DIR: home,
    WHALESHARK_TERMINAL_HOST: "detached",
  }))
    vi.stubEnv(key, value);
  lines.length = starts.length = fixture.launches = prompts = listings = switches = 0;
  fixture.history = "";
  fixture.get.mockReset().mockImplementation((path: string) => {
    if (path === "/session?limit=1") return { data: [{ id: fixture.history }] };
    if (path === "/model")
      return {
        data: [
          { providerID: "test", id: "plain", name: "Plain", variants: [] },
          {
            providerID: "test",
            id: "example",
            name: "Example",
            variants: [{ id: "high" }],
            capabilities: { input: ["text", "image"] },
          },
        ],
      };
    return { data: null };
  });
  onList = async () => {};
  send = "fail";
  vi.spyOn(console, "log").mockImplementation((...args) => lines.push(args.join(" ")));
  vi.spyOn(ClientConnection.prototype, "call").mockImplementation(async function (
    this: ClientConnection,
    method,
    params,
    options,
  ) {
    if (method === "agents.models" && ++listings === 1) await onList();
    if (method === "sessions.start") {
      starts.push(params);
      if (fixture.setup === "sessions") throw new Error("Reached Claude Code session start");
    }
    if (method === "sessions.setModel") switches++;
    if (method === "sessions.send") {
      prompts++;
      if (
        fixture.setup === "opencode" &&
        params &&
        "session" in params &&
        typeof params.session === "string"
      ) {
        session = params.session;
        params = { session, text: prompts === 1 ? send : "fail" };
      }
    }
    return original.call(this, method, params, options);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const runners = [
  ["Claude Code", "sessions", "stand-in-small", () => runClaudeCodeCheck()],
  ["Claude Code tools", "sessions", "stand-in-small", () => runToolsCheck()],
  ["Pi", "pi", "other/reason/v2", () => runPiCheck()],
  ["Pi usage", "pi", "other/reason/v2", () => runPiCheck("--usage")],
  ["OpenCode usage", "opencode", "test/plain", () => runOpenCodeCheck("--usage")],
  [
    "Claude Code usage",
    "sessions",
    "stand-in-small",
    () => runClaudeCodeCheck({ usageOnly: true }),
  ],
  [
    "Claude Code subagents",
    "sessions",
    "stand-in-small",
    () => runClaudeCodeCheck({ subagentsOnly: true }),
  ],
  ["Pi tools", "pi", "other/reason/v2", () => runPiCheck("--tools")],
  ["Pi conversation", "pi", "other/reason/v2", () => runPiCheck("--conversation")],
  ["OpenCode", "opencode", "test/plain", () => runOpenCodeCheck()],
  ["OpenCode approvals", "opencode", "test/plain", () => runOpenCodeCheck("--approvals")],
  ["OpenCode conversation", "opencode", "test/plain", () => runOpenCodeCheck("--conversation")],
] as const;
for (const [name, setup, chosen, run] of runners) {
  test.each(["unset", "chosen", "unknown", "malformed"])(
    name + " runner checks CHECK_MODEL (%s)",
    async (state) => {
      fixture.setup = setup;
      vi.stubEnv(
        "CHECK_MODEL",
        state === "unset"
          ? undefined
          : state === "chosen"
            ? chosen
            : state === "unknown"
              ? "missing"
              : "bad id",
      );
      const code = await run();
      if (state === "malformed") {
        expect(fixture.launches).toBe(0);
        expect(lines[0]).toContain("Invalid CHECK_MODEL");
        expect(code).toBe(1);
      } else if (state === "unknown") {
        expect(lines.join(" ")).toContain("Unknown CHECK_MODEL");
        expect(starts).toEqual([]);
        expect(prompts).toBe(0);
        expect(code).toBe(1);
        if (setup === "opencode") expect(lines).toContain("UNVERIFIED private listeners");
      } else {
        expect(starts.length, lines.join(" ")).toBeGreaterThan(0);
        if (state === "chosen") {
          expect(lines[0]).toBe("CHECK_MODEL " + chosen);
          expect(listings).toBe(fixture.launches);
          expect(switches).toBe(0);
          for (const start of starts) expect(start).toMatchObject({ model: chosen });
          if (name === "Pi tools") {
            expect(starts).toHaveLength(2);
            expect(code, lines.join(" ")).toBe(0);
          }
        } else expect(lines.join(" ")).not.toContain("CHECK_MODEL");
      }
    },
    30000,
  );
}

test.each(["pi", "opencode", "sessions"])(
  "the %s runner observes changes from the first availability listing",
  async (setup) => {
    fixture.setup = setup;
    vi.stubEnv(
      "CHECK_MODEL",
      setup === "pi" ? "other/reason/v2" : setup === "sessions" ? "stand-in-small" : "test/plain",
    );
    onList = async () => {
      fixture.history = "new";
      const dir = join(home, setup === "pi" ? "pi-sessions" : "projects");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "new.jsonl"), "{}");
    };
    if (setup === "pi") await runPiCheck("--conversation");
    else if (setup === "sessions") await runClaudeCodeCheck();
    else await runOpenCodeCheck("--conversation");
    expect(lines.join(" ")).toContain(
      setup === "pi"
        ? "Listing changed the Pi session store"
        : setup === "sessions"
          ? "0 session file(s) before the listing and 1 after it"
          : "FAIL models listed without a new history entry",
    );
    expect(listings).toBe(1);
  },
  20000,
);

test.each([undefined, "--conversation", "--approvals"] as const)(
  "OpenCode reports the failed turn and only the launched listener (%s)",
  async (mode) => {
    fixture.setup = "opencode";
    vi.stubEnv("CHECK_MODEL", "test/plain");
    expect(await runOpenCodeCheck(mode)).toBe(1);
    const failure =
      mode === "--conversation" ? "initial model" : mode === "--approvals" ? "allow once" : "reply";
    expect(lines).toContain("FAIL " + failure + " No provider available.");
    expect(lines).toContain(
      "UNVERIFIED " +
        (mode === "--conversation"
          ? "compaction and context"
          : mode === "--approvals"
            ? "deny"
            : "resume") +
        ": No provider available.",
    );
    expect(lines.filter((line) => line.startsWith("PASS private server "))).toHaveLength(1);
    expect(lines).toContain("PASS private listeners");
    expect(fixture.launches).toBe(1);
    expect(prompts).toBe(1);
  },
  20000,
);

test.each(["matching", "before", "after", "identity", "sequence", "vision"])(
  "OpenCode compares the observed session and both context snapshots (%s)",
  async (scenario) => {
    fixture.setup = "opencode";
    const chosen = scenario === "vision" ? "example" : "plain";
    vi.stubEnv("CHECK_MODEL", "test/" + chosen);
    send = "compact";
    let snapshot = 0;
    const get = fixture.get.getMockImplementation()!;
    fixture.get.mockImplementation((path: string) => {
      if (path.startsWith("/session?limit=1&directory=")) {
        snapshot++;
        return {
          data: [
            {
              id:
                scenario === "identity" && snapshot === 1
                  ? "ses_other"
                  : usageReference(fixture.data, session),
            },
          ],
        };
      }
      if (path.includes("/message?"))
        return { data: [{ model: { providerID: "test", id: chosen } }] };
      if (path.endsWith("/context/usage"))
        return {
          data: {
            sessionID: path.split("/")[3],
            throughSeq: (snapshot === 3 ? 2 : 1) + (scenario === "sequence" ? 1 : 0),
            window: {
              measured:
                (scenario === "before" && snapshot === 2) ||
                (scenario === "after" && snapshot === 3)
                  ? 322
                  : 321,
              limit: 0,
            },
          },
        };
      return get(path);
    });
    await runOpenCodeCheck("--conversation");
    expect(lines, lines.join(" ")).toContain(
      (scenario === "matching" || scenario === "vision" ? "PASS" : "FAIL") +
        " compaction and context",
    );
    expect(lines).toContain("SKIP model and level skipped: one model chosen");
    expect(starts).toEqual([expect.objectContaining({ model: "test/" + chosen })]);
    expect(switches).toBe(0);
    if (scenario === "matching")
      expect(lines).toContain("FAIL steer during a tool No provider available.");
  },
  20000,
);

test("an OpenCode launch without a private listener fails the listener check", async () => {
  fixture.setup = "opencode-nonloopback";
  vi.stubEnv("CHECK_MODEL", undefined);
  expect(await runOpenCodeCheck()).toBe(1);
  expect(lines).toContain("FAIL private listeners");
  expect(lines.some((line) => line.startsWith("PASS private server"))).toBe(false);
}, 30000);

test("the chosen Pi model cannot hide settings changes during listing", async () => {
  fixture.setup = "pi";
  vi.stubEnv("CHECK_MODEL", "other/reason/v2");
  onList = () => writeFile(join(home, "settings.json"), "{}");
  expect(await runPiCheck("--conversation")).toBe(1);
  expect(lines).toContain("Listing changed Pi settings.");
  expect(starts).toHaveLength(0);
}, 20000);
