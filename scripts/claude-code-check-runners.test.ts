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
  fixture.get.mockReset().mockImplementation((path: string) => {
    if (path === "/session?limit=1") return { data: [{ id: "" }] };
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
function choose(setup: string, model: string | undefined) {
  fixture.setup = setup;
  vi.stubEnv("CHECK_MODEL", model);
}

test.each([
  ["Claude Code", "sessions", "stand-in-small", () => runClaudeCodeCheck()],
  ["Claude Code tools", "sessions", "stand-in-small", () => runToolsCheck()],
  ["Pi tools", "pi", "other/reason/v2", () => runPiCheck("--tools")],
] as const)(
  "the %s runner starts every session on CHECK_MODEL",
  async (name, setup, chosen, run) => {
    choose(setup, chosen);
    const code = await run();
    expect(starts.length, lines.join(" ")).toBeGreaterThan(0);
    expect(lines[0]).toBe("CHECK_MODEL " + chosen);
    expect(listings).toBe(fixture.launches);
    expect(switches).toBe(0);
    for (const start of starts) expect(start).toMatchObject({ model: chosen });
    if (name === "Pi tools") {
      expect(starts).toHaveLength(2);
      expect(code, lines.join(" ")).toBe(0);
    }
  },
  30000,
);

test("the OpenCode runner refuses a CHECK_MODEL the agent does not list, before any turn", async () => {
  choose("opencode", "missing");
  expect(await runOpenCodeCheck()).toBe(1);
  expect(lines.join(" ")).toContain("Unknown CHECK_MODEL");
  expect(starts).toEqual([]);
  expect(prompts).toBe(0);
  expect(lines).toContain("UNVERIFIED private listeners");
}, 30000);

test("a CHECK_MODEL that is no model id is refused before a server starts", async () => {
  choose("sessions", "bad id");
  expect(await runClaudeCodeCheck()).toBe(1);
  expect(fixture.launches).toBe(0);
  expect(lines[0]).toContain("Invalid CHECK_MODEL");
});

test.each(["pi", "sessions"])(
  "the %s runner observes changes from the first availability listing",
  async (setup) => {
    fixture.setup = setup;
    vi.stubEnv("CHECK_MODEL", setup === "pi" ? "other/reason/v2" : "stand-in-small");
    onList = async () => {
      const dir = join(home, setup === "pi" ? "pi-sessions" : "projects");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "new.jsonl"), "{}");
    };
    if (setup === "pi") await runPiCheck("--conversation");
    else await runClaudeCodeCheck();
    expect(lines.join(" ")).toContain(
      setup === "pi"
        ? "Listing changed the Pi session store"
        : "0 session file(s) before the listing and 1 after it",
    );
    expect(listings).toBe(1);
  },
  20000,
);

test("the OpenCode runner starts on CHECK_MODEL, reports the failed turn and only the launched listener", async () => {
  choose("opencode", "test/plain");
  expect(await runOpenCodeCheck()).toBe(1);
  expect(starts.length).toBeGreaterThan(0);
  for (const start of starts) expect(start).toMatchObject({ model: "test/plain" });
  expect(lines[0]).toBe("CHECK_MODEL test/plain");
  expect(listings).toBe(1);
  expect(switches).toBe(0);
  expect(lines).toContain("FAIL reply No provider available.");
  expect(lines).toContain("UNVERIFIED resume: No provider available.");
  expect(lines.filter((line) => line.startsWith("PASS private server "))).toHaveLength(1);
  expect(lines).toContain("PASS private listeners");
  expect(fixture.launches).toBe(1);
  expect(prompts).toBe(1);
}, 20000);

test("OpenCode fails compaction when the context after it differs from the observed session", async () => {
  choose("opencode", "test/plain");
  send = "compact";
  let snapshot = 0;
  const get = fixture.get.getMockImplementation()!;
  fixture.get.mockImplementation((path: string) => {
    if (path.startsWith("/session?limit=1&directory=")) {
      snapshot++;
      return { data: [{ id: usageReference(fixture.data, session) }] };
    }
    if (path.includes("/message?"))
      return { data: [{ model: { providerID: "test", id: "plain" } }] };
    if (path.endsWith("/context/usage"))
      return {
        data: {
          sessionID: path.split("/")[3],
          throughSeq: snapshot === 3 ? 2 : 1,
          window: { measured: snapshot === 3 ? 322 : 321, limit: 0 },
        },
      };
    return get(path);
  });
  await runOpenCodeCheck("--conversation");
  expect(lines, lines.join(" ")).toContain("FAIL compaction and context");
  expect(lines).toContain("FAIL steer during a tool No provider available.");
  expect(lines).toContain("SKIP model and level skipped: one model chosen");
  expect(starts).toEqual([expect.objectContaining({ model: "test/plain" })]);
  expect(switches).toBe(0);
}, 20000);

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
