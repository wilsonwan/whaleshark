import { environmentReader } from "../agent-environment.ts";
import { installedOpenCode, openCodeAdapter } from "../opencode.ts";
import { Programs, programs } from "../program.ts";
import { piAdapter } from "../pi.ts";
import { Sessions } from "../sessions.ts";
import type { SessionRecord } from "../session-store.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  readFileSync,
  mkdirSync,
  renameSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { AgentState, Reply, SetupRun, SetupStep } from "@whaleshark/protocol";
import type { AgentAdapter, AgentCheck } from "../adapter.ts";
import { TestJobs } from "../test-jobs.ts";
import { TestClock } from "../test-sessions.ts";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { isRunning, waitUntilGone } from "../test-session-server.ts";
import { setupAdapter } from "./test-adapter.ts";

let home: string;
let clock: TestClock;
let adapters: AgentAdapter[];
let state: AgentState;
let logs: string[];
const signIn = { agent: "a", action: "signIn", provider: "abc" };
const install = { agent: "a", action: "install" };
type Peer = ReturnType<typeof setupConnection>;
const peers: Peer[] = [];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "set-"));
  symlinkSync("/bin/bash", join(home, "bash"));
  program("echo ready; read -r answer");
  clock = new TestClock();
  logs = [];
  state = "unknown";
  adapters = Array.from("abcdef", (id) => ({
    ...setupAdapter,
    id,
    name: id.toUpperCase(),
    check: async () => ({
      state,
      version: state === "missing" ? null : "1",
      message: "check",
    }),
  }));
});
afterEach(() => {
  for (const peer of peers.splice(0)) peer.connection.closed();
  clock.advance(905000);
  rmSync(home, { recursive: true, force: true });
});

function program(body: string) {
  for (const name of ["install", "agent"])
    writeFileSync(join(home, name), "#!/bin/bash\n" + body, { mode: 0o700 });
}

function sharedHandlers() {
  return setupHandlers({
    adapters,
    home,
    dataDir: join(home, "data"),
    sessionClock: clock,
    environment: async () => ({ HOME: home, PATH: home }),
    log: (line) => logs.push(line),
  });
}

function connect(handlers = sharedHandlers()) {
  const peer = setupConnection({ handlers });
  peers.push(peer);
  peer.hello();
  return peer;
}

let id = 0;
async function call(peer: Peer, method: string, params: Record<string, unknown> = {}) {
  const request = ++id;
  peer.request(request, "agents.setup" + method, params);
  await new Promise((resolve) => setImmediate(resolve));
  const reply = peer.sent.find((m): m is Reply => m.type === "reply" && m.id === request);
  if (!reply) throw new Error("Missing reply");
  return reply;
}

/**
 * Types as soon as the server takes it. A program can answer an input before the terminal reports
 * that input as written, and until then the server refuses the next one without writing it.
 */
async function type(peer: Peer, input: Record<string, unknown>) {
  await waitFor(async () => expect((await call(peer, "Input", input)).error).toBeUndefined());
}

async function request(peer: Peer, method: string, params: Record<string, unknown>) {
  const number = ++id;
  peer.request(number, method, params);
  const response = await waitFor(() => {
    const reply = peer.sent.find((m): m is Reply => m.type === "reply" && m.id === number);
    if (!reply) throw new Error("Waiting for " + method);
    return reply;
  }, 5000);
  expect(response.error).toBeUndefined();
  return response.result!;
}

async function runs(peer: Peer) {
  return (await call(peer, "Runs")).result?.runs as (SetupRun & { text?: string })[];
}

async function begin(peer: Peer, params: Record<string, unknown> = signIn) {
  const reply = await call(peer, "Start", params);
  expect(reply.error).toBeUndefined();
  return (reply.result!.run as SetupRun).id;
}

function waitFor<T>(check: () => T | Promise<T>, timeout = 1000) {
  return vi.waitFor(check, { interval: 5, timeout });
}

function pieces(peer: Peer) {
  return peer.sent.flatMap((e) =>
    e.type === "event" && e.name === "agents.setupOutput"
      ? [e.data as { text: string; link?: string; replace?: true }]
      : [],
  );
}

function output(peer: Peer) {
  return pieces(peer)
    .map((piece) => piece.text)
    .join("");
}

async function done(peer: Peer, run: string) {
  await waitFor(() =>
    expect(
      peer.sent.some(
        (e) =>
          e.type === "event" &&
          e.name === "agents.setupChanged" &&
          (e.data.run as SetupRun).id === run &&
          (e.data.run as SetupRun).state !== "running",
      ),
    ).toBe(true),
  );
  return (await runs(peer)).find((row) => row.id === run);
}

test("action, readiness, provider and run refusals are ordered", async () => {
  adapters[1] = {
    ...adapters[1],
    setup: { install: { command: null, docs: "https://example.org" } },
  };
  adapters[2] = { ...adapters[2], setup: { signIn: { program: () => undefined, args: [] } } };
  const peer = connect();
  async function refusal(params: Record<string, unknown>, code: string, message?: string) {
    const result = await call(peer, "Start", params);
    expect(result.error?.code).toBe(code);
    if (message) expect(result.error?.message).toBe(message);
  }
  await refusal({ ...signIn, agent: "no", provider: "-x" }, "unknown_agent");
  await refusal(
    { ...signIn, agent: "b" },
    "unsupported",
    "Whaleshark cannot sign in to this agent.",
  );
  await refusal({ ...install, agent: "b" }, "unsupported", "Whaleshark cannot install this agent.");
  await refusal({ ...signIn, agent: "c" }, "invalid_params");
  await refusal({ agent: "c", action: "signIn" }, "agent_unavailable");
  for (const check of ["missing", "outdated", "ready", "signed-out"] as const) {
    state = check;
    clock.advance(10000);
    if (check === "ready" || check === "signed-out")
      await refusal({ ...install, provider: "?" }, "invalid_params", "A is already installed.");
    else await refusal({ ...signIn, provider: "?" }, "agent_unavailable", "Install A first.");
  }
  state = "unknown";
  clock.advance(10000);
  await refusal(
    { ...install, provider: "a" },
    "invalid_params",
    "Name the provider to sign in to.",
  );
  program("exec /bin/sleep 90");
  await begin(peer, install);
  for (const provider of [undefined, "", "-x", "_x", ".x", "a".repeat(65), "a b", "a;", "a$", "Å"])
    await refusal({ ...signIn, provider }, "invalid_params", "Name the provider to sign in to.");
  await refusal(signIn, "setup_busy", "A is already being set up.");
  expect(await runs(peer)).toHaveLength(1);
});

test("the last slot is reserved before two simultaneous starts can take it", async () => {
  const peer = connect();
  for (const agent of ["a", "b", "c"]) await begin(peer, { ...signIn, agent });
  const replies = await Promise.all(
    ["d", "e"].map((agent) => call(peer, "Start", { ...signIn, agent })),
  );
  expect(replies.filter((r) => r.result)).toHaveLength(1);
  expect(replies.find((r) => r.error)?.error).toEqual({
    code: "setup_busy",
    message: "Too many setups are running.",
  });
  expect(await runs(peer)).toHaveLength(4);
});

test("the starting connection disappearing during the check cancels the launch", async () => {
  const first = pendingCheck();
  adapters[0] = { ...adapters[0], check: () => first.promise };
  const peer = connect();
  peer.request(0, "agents.setupStart", install);
  peer.connection.closed();
  first.resolve({ state: "outdated", message: "update", version: "1" });
  await new Promise((resolve) => setImmediate(resolve));
  expect(logs.some((line) => line.startsWith("Started setup"))).toBe(false);
});

test("the 15 minute deadline ends a sign-in and a stalled writer holds one line", async () => {
  program("echo ready; exec /bin/sleep 90");
  const peer = connect();
  const run = await begin(peer, signIn);
  await waitFor(() => expect(output(peer)).toContain("ready"));
  expect(peer.sent.slice(1, 4).map((e) => (e.type === "event" ? e.name : e.type))).toEqual([
    "reply",
    "agents.setupChanged",
    "agents.setupOutput",
  ]);
  const [, second] = await Promise.all([
    call(peer, "Input", { run, text: "🐟".repeat(4096) }),
    call(peer, "Input", { run, text: "more" }),
  ]);
  expect(second.error?.code).toBe("setup_busy");
  const signals = vi.spyOn(process, "kill");
  try {
    clock.advance(899999);
    expect(signals).not.toHaveBeenCalledWith(expect.any(Number), "SIGKILL");
  } finally {
    signals.mockRestore();
  }
  expect((await runs(peer))[0].state).toBe("running");
  clock.advance(1);
  expect(await done(peer, run)).toMatchObject({
    state: "timed-out",
    exitCode: null,
    check: "unknown",
  });
});

test("stop allows exactly five seconds then kills the ignoring group only", async () => {
  program(`trap '' TERM HUP
/bin/sleep 90 &
echo "$$ $!"
wait`);
  const outside = spawn("/bin/sleep", ["90"], { cwd: home, env: { HOME: home, PATH: home } });
  try {
    const peer = connect();
    const run = await begin(peer);
    await waitFor(() => expect(output(peer)).toMatch(/^\d+ \d+\n/));
    const pids = output(peer).trim().split(" ").map(Number);
    expect((await call(peer, "Stop", { run })).result).toEqual({});
    clock.advance(4999);
    expect(pids.every(isRunning)).toBe(true);
    clock.advance(1);
    expect(await done(peer, run)).toMatchObject({ state: "stopped", exitCode: null });
    await Promise.all(pids.map((pid) => waitUntilGone(pid)));
    expect(isRunning(outside.pid!)).toBe(true);
  } finally {
    outside.kill();
    await once(outside, "exit");
  }
});

test("the last eight summaries expire after ten minutes", async () => {
  program("exit 0");
  const peer = connect();
  const ids: string[] = [];
  for (let n = 0; n < 9; n++) {
    const run = await begin(peer);
    ids.push(run);
    expect(await done(peer, run)).toMatchObject({ state: "succeeded", exitCode: 0 });
  }
  clock.advance(599999);
  expect((await runs(peer)).map((r) => r.id)).toEqual(ids.slice(1));
  clock.advance(1);
  expect(await runs(peer)).toEqual([]);
});

test("a check already in flight cannot release the slot or supply the final state", async () => {
  const old = pendingCheck();
  const fresh = pendingCheck();
  const check = vi
    .fn<AgentAdapter["check"]>()
    .mockResolvedValueOnce({ state: "ready", version: null })
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise);
  adapters[0] = { ...adapters[0], check };
  const peer = connect();
  const run = await begin(peer);
  await waitFor(() => expect(output(peer)).toContain("ready"));
  clock.advance(10000);
  peer.request(0, "agents.list", {});
  await call(peer, "Input", { run, text: "done" });
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
  old.resolve({ state: "missing", version: null, message: "missing" });
  await waitFor(() => expect(check).toHaveBeenCalledTimes(3));
  expect((await runs(peer))[0].state).toBe("running");
  fresh.resolve({ state: "signed-out", version: null, message: "sign in" });
  expect(await done(peer, run)).toMatchObject({ check: "signed-out" });
  expect(check).toHaveBeenCalledTimes(3);
});

function pendingCheck() {
  let resolve!: (value: AgentCheck) => void;
  const promise = new Promise<AgentCheck>((finish) => {
    resolve = finish;
  });
  return { resolve, promise };
}

test("an update rechecks working turns after waiting for readiness", async () => {
  const check = pendingCheck();
  const peer = connect();
  const busy = vi.spyOn(Sessions.prototype, "hasRunningTurn").mockReturnValue(false);
  try {
    adapters[0] = { ...adapters[0], check: () => check.promise };
    const waiting = connect();
    const reply = call(waiting, "Start", install);
    busy.mockReturnValue(true);
    check.resolve({ state: "outdated", version: "1", message: "update" });
    expect((await reply).error).toEqual({
      code: "session_busy",
      message: "A session of A is working. Wait for it to finish.",
    });
    expect(busy).toHaveBeenCalledWith("a");
    state = "missing";
    await begin(peer, install);
  } finally {
    busy.mockRestore();
  }
});

test.each([
  ["a sign-in that worked", signIn, "exit 0", undefined],
  ["a sign-in that failed", signIn, "exit 1", true],
  ["an install", install, "exit 0", true],
])("an unknown sign-in after %s", async (_, params, body, signInUnknown) => {
  program(body);
  const check = vi.fn(async (): Promise<AgentCheck> => {
    if (params === install && !check.mock.calls[1])
      return { state: "missing", version: null, message: "missing" };
    return { state: "ready", version: "1", signInUnknown: true };
  });
  adapters[0] = { ...adapters[0], check };
  const peer = connect();
  await done(peer, await begin(peer, params));
  peer.request(0, "agents.list", {});
  await waitFor(() => {
    const reply = peer.sent.find((m): m is Reply => m.type === "reply" && m.id === 0);
    const [agent] = reply!.result!.agents as { state: string; signInUnknown?: true }[];
    expect([agent!.state, agent!.signInUnknown]).toEqual(["ready", signInUnknown]);
  });
});

test("the first check after installation and a later fresh check see changed Windows folders", async () => {
  const registryPath = join(home, "registry");
  program('printf "D:/New Tools" > "$HOME/registry"');
  const files = new Map([
    ["D:\\New Tools\\opencode.EXE", "2.6.0"],
    ["E:\\Updated\\opencode.EXE", "2.7.0"],
  ]);
  const jobs = new TestJobs();
  jobs.onResume = (pid) => {
    const { command, pipes } = jobs.starts.at(-1)!;
    pipes[1]!.end(files.get(command)!);
    jobs.exit(pid);
  };
  const system = new Programs(
    true,
    {
      isFile: (name) => files.has(name),
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    },
    { jobs, clock },
  );
  const probes = vi.spyOn(system, "start");
  const read = vi.fn(async (): Promise<[null, { kind: string; value: string } | null]> => [
    null,
    existsSync(registryPath) ? { kind: "String", value: readFileSync(registryPath, "utf8") } : null,
  ]);
  const adapter = openCodeAdapter({ locate: installedOpenCode, clock });
  const environment = environmentReader({
    system,
    env: { HOME: home, Path: "D:\\old" },
    registry: read,
  });
  const peer = connect(
    setupHandlers({
      home,
      dataDir: join(home, "data"),
      sessionClock: clock,
      environment,
      environmentSystem: system,
      adapters: [{ ...adapter, id: "a", setup: { install: setupAdapter.setup!.install } }],
    }),
  );
  const list = async () => (await request(peer, "agents.list", {})).agents;
  expect(await list()).toMatchObject([{ state: "missing", version: null }]);
  const bash = vi.spyOn(programs, "find").mockReturnValueOnce(join(home, "bash"));
  try {
    const run = await begin(peer, install);
    expect(await done(peer, run)).toMatchObject({ state: "succeeded", check: "ready" });
  } finally {
    bash.mockRestore();
  }
  expect(await list()).toMatchObject([{ state: "ready", version: "2.6.0" }]);
  expect(probes).toHaveBeenCalledExactlyOnceWith(
    "D:\\New Tools\\opencode.EXE",
    ["--version"],
    { HOME: home, PATH: "D:/New Tools;D:\\old" },
    home,
  );
  expect(read).toHaveBeenCalledTimes(2);
  writeFileSync(registryPath, "E:/Updated");
  clock.advance(10_000);
  expect(await list()).toMatchObject([{ state: "ready", version: "2.7.0" }]);
  expect(read).toHaveBeenCalledTimes(3);
});

test("a nonzero update exit keeps the download error unless the installed version changes", async () => {
  const adapter = adapters[0]!;
  const version = join(home, "version");
  writeFileSync(version, "1");
  adapters[0] = {
    ...adapter,
    setup: { ...adapter.setup, install: { ...adapter.setup!.install!, update: ["update"] } },
    check: async () => ({
      state: "unknown",
      version: readFileSync(version, "utf8"),
      message: "check",
    }),
  };
  const error = "curl: (6) Could not resolve host: example.org";
  program(`if [[ -e "$HOME/download" ]]; then printf 2 > "$HOME/version"; fi
echo "${error}" >&2
exit 6`);
  const peer = connect();
  expect(await done(peer, await begin(peer, install))).toMatchObject({
    state: "failed",
    check: "unknown",
    exitCode: 6,
    reason:
      "A could not be downloaded. Check the internet connection of this computer, then try again.",
    log: expect.stringContaining(error),
  });
  writeFileSync(join(home, "download"), "");
  expect(await done(peer, await begin(peer, install))).toMatchObject({
    state: "succeeded",
    check: "unknown",
    exitCode: 6,
  });
});

test("an update runs only the installation checked on the saved PATH", async () => {
  const selected = join(home, "selected");
  mkdirSync(selected);
  program('echo wrong > "$HOME/wrong"');
  writeFileSync(
    join(selected, "selected-agent"),
    '#!/bin/bash\necho "$1 $PATH" > "$HOME/updated"',
    {
      mode: 0o700,
    },
  );
  const setup = setupAdapter.setup!;
  adapters[0] = {
    ...adapters[0],
    setup: {
      install: { ...setup.install!, update: ["update"] },
      signIn: {
        ...setup.signIn!,
        program: (env) => ({
          command: join(env.PATH, env.PATH === selected ? "selected-agent" : "agent"),
          args: [],
        }),
      },
    },
    check: async ({ env }) =>
      env.PATH === selected && !existsSync(join(home, "updated"))
        ? { state: "outdated", version: "1", message: "update" }
        : { state: "ready", version: "2" },
  };
  const peer = connect();
  const number = ++id;
  peer.request(number, "settings.update", {
    agentPreferences: { a: { env: [{ name: "PATH", value: selected }] } },
  });
  await waitFor(() =>
    expect(peer.sent).toContainEqual(expect.objectContaining({ type: "reply", id: number })),
  );
  const list = ++id;
  peer.request(list, "agents.list", {});
  await waitFor(() => {
    const reply = peer.sent.find((m): m is Reply => m.type === "reply" && m.id === list);
    expect(reply?.result?.agents).toContainEqual(
      expect.objectContaining({
        id: "a",
        setup: expect.objectContaining({
          install: expect.objectContaining({ command: "selected-agent update" }),
        }),
      }),
    );
  });
  const run = await done(peer, await begin(peer, install));
  expect(existsSync(join(home, "wrong"))).toBe(false);
  expect(readFileSync(join(home, "updated"), "utf8")).toBe(`update ${home}\n`);
  expect(run).toMatchObject({ state: "succeeded", check: "ready" });
});

test("a different installation on PATH cannot make a failed update succeed", async () => {
  const other = join(home, "other");
  mkdirSync(other);
  writeFileSync(join(other, "agent"), "#!/bin/bash\necho 2", { mode: 0o700 });
  const setup = setupAdapter.setup!;
  adapters[0] = {
    ...adapters[0],
    setup: {
      install: { ...setup.install!, update: ["update"] },
      signIn: {
        ...setup.signIn!,
        program: (env) => ({ command: join(env.PATH, "agent"), args: [] }),
      },
    },
    check: async ({ env }) =>
      env.PATH === other
        ? { state: "ready", version: "2" }
        : { state: "outdated", version: "1", message: "update" },
  };
  program(
    'echo waiting; while [[ ! -e "$HOME/finish" ]]; do /bin/sleep 0.01; done; echo "download failed"; exit 6',
  );
  const peer = connect();
  const run = await begin(peer, install);
  await waitFor(() => expect(output(peer)).toContain("waiting"));
  const number = ++id;
  peer.request(number, "settings.update", {
    agentPreferences: { a: { env: [{ name: "PATH", value: other }] } },
  });
  await waitFor(() =>
    expect(peer.sent).toContainEqual(expect.objectContaining({ type: "reply", id: number })),
  );
  writeFileSync(join(home, "finish"), "");
  expect(await done(peer, run)).toMatchObject({
    state: "failed",
    check: "ready",
    exitCode: 6,
    log: expect.stringContaining("download failed"),
  });
});

test("an unavailable executable gives a fixed failure", async () => {
  chmodSync(join(home, "agent"), 0o600);
  const peer = connect();
  const run = await begin(peer);
  expect(await done(peer, run)).toMatchObject({ state: "failed", check: "unknown" });
  expect(output(peer)).toBe("Whaleshark could not start the setup command.\n");
});

test("failure text includes the whole reason within 1024 code points", async () => {
  adapters[0] = { ...adapters[0], name: "🐋".repeat(1024) };
  state = "ready";
  const peer = connect();
  const message = (await call(peer, "Start", install)).error!.message;
  expect(Array.from(message)).toHaveLength(1024);
  expect(message).toMatch(/ is already installed\.$/);
});

test("the executable path and arguments with spaces stay intact", async () => {
  program('[[ "$#" == 3 && "$1" == "one argument" && "$2" == "two words" && "$3" == "abc" ]]');
  const command = join(home, "a program");
  renameSync(join(home, "agent"), command);
  adapters[0] = {
    ...adapters[0],
    setup: {
      signIn: {
        program: () => ({ command, args: ["one argument"] }),
        args: ["two words", "{provider}"],
      },
    },
  };
  const peer = connect();
  expect(await done(peer, await begin(peer))).toMatchObject({ state: "succeeded" });
});

test("a failed start reply frees the reservation before any program launches", async () => {
  const handlers = sharedHandlers();
  let fail = false;
  const first = setupConnection({ handlers, failWrites: () => fail });
  first.hello();
  const peer = connect(handlers);
  fail = true;
  first.request(++id, "agents.setupStart", install);
  await new Promise((resolve) => setImmediate(resolve));
  expect(await runs(peer)).toEqual([]);
  expect(logs.some((line) => line.startsWith("Started setup"))).toBe(false);
  program("exit 0");
  expect(await done(peer, await begin(peer, install))).toMatchObject({ state: "succeeded" });
});

test.each(["PI_CODING_AGENT_DIR", "HOME", "relative PI_CODING_AGENT_DIR", "nothing"])(
  "handlers add a provider, accept a private key and list models despite a signed-out default with saved %s",
  providerSetup,
);

async function providerSetup(setting: string) {
  const relative = setting === "relative PI_CODING_AGENT_DIR";
  const nothing = setting === "nothing";
  const name = relative ? "PI_CODING_AGENT_DIR" : nothing ? "HOME" : setting;
  const agentHome = relative || nothing ? join(home, "agent-home") : home;
  const custom = nothing ? agentHome : join(agentHome, "custom");
  const saved = relative ? "custom" : custom;
  const folder = name === "HOME" ? join(custom, ".pi/agent") : custom;
  const inherited = name === "HOME" ? join(home, ".pi/agent") : join(home, "inherited");
  mkdirSync(folder, { recursive: true });
  mkdirSync(join(home, "data"));
  writeFileSync(join(folder, "settings.json"), JSON.stringify({ defaultProvider: "example" }));
  const script = join(home, "stand-in.mjs");
  program(`case "$*" in
  --version) echo 1.10.0 ;;
  "auth check --provider example") exit 1 ;;
  *--extension*) echo '[]' ;;
  "auth login studio --api-key")
    echo "Enter key"
    read -r key
    echo "$key"
    echo yes > "\${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/signed-in" ;;
  *rpc*) exec "${process.execPath}" "${script}" ;;
  *) exit 2 ;;
esac`);
  writeFileSync(
    script,
    `import {readFileSync,existsSync} from "node:fs";
 import {createInterface} from "node:readline";
 const folder=process.env.PI_CODING_AGENT_DIR ?? process.env.HOME+"/.pi/agent";
 for await(const line of createInterface({input:process.stdin})){
 const {id,type:command}=JSON.parse(line);
 const models=existsSync(folder+"/signed-in")?JSON.parse(readFileSync(folder+"/models.json")).providers.studio.models.map(model=>({...model,provider:"studio",reasoning:false})):[];
 const data=command==="get_state"?{sessionId:"test"}:{models};
 console.log(JSON.stringify({type:"response",id,command,success:true,data}));
 }`,
  );
  const adapter = piAdapter(
    (env) => (env[name] === custom ? { command: join(home, "agent"), args: [] } : undefined),
    clock,
  );
  const peer = connect(
    setupHandlers({
      adapters: [adapter],
      home,
      dataDir: join(home, "data"),
      sessionClock: clock,
      environment: async () => ({
        HOME: agentHome,
        PATH: home,
        ...(name !== "HOME" && { PI_CODING_AGENT_DIR: inherited }),
      }),
    }),
  );
  const agent = adapter.id;
  await request(peer, "settings.update", {
    agentPreferences: { [agent]: { env: nothing ? [] : [{ name, value: saved }] } },
  });
  expect(
    await request(peer, "agents.setupProviders", {
      agent,
      action: "add",
      provider: {
        id: "studio",
        baseUrl: "https://example.org",
        api: "openai-completions",
        models: ["one", "two"],
      },
    }),
  ).toMatchObject({ providers: [{ id: "studio", removable: true }] });
  expect(existsSync(inherited)).toBe(false);
  expect(readFileSync(join(folder, "models.json"), "utf8")).toContain("studio");
  expect(await request(peer, "agents.list", {})).toMatchObject({
    agents: [{ state: "signed-out", setup: { signIn: { providerMethods: { canAdd: true } } } }],
  });
  const start = await request(peer, "agents.setupStart", {
    agent,
    action: "signIn",
    provider: "studio",
    apiKey: true,
  });
  const run = (start.run as SetupRun).id;
  await waitFor(() => expect(output(peer)).toContain("Enter key"));
  const key = crypto.randomUUID();
  await request(peer, "agents.setupInput", { run, text: key });
  expect(await done(peer, run)).toMatchObject({ state: "succeeded", check: "ready" });
  expect(existsSync(join(folder, "signed-in"))).toBe(true);
  expect(await request(peer, "agents.models", { agent })).toMatchObject({
    models: [{ id: "studio/one" }, { id: "studio/two" }],
  });
  expect(JSON.stringify(peer.sent).includes(key)).toBe(false);
}
test("a failed key command reports a safe next step without echoing terminal output", async () => {
  program('printf "ready\\n\\033]unfinished"; read -r line; echo "$line"; echo sensitive; exit 1');
  const peer = connect();
  const run = await begin(peer, { ...signIn, apiKey: true });
  await waitFor(() => expect(output(peer)).toContain("ready"));
  const key = crypto.randomUUID();
  await call(peer, "Input", { run, text: key });
  expect(await done(peer, run)).toMatchObject({ state: "failed", apiKeyFailed: true });
  expect(output(peer).includes(key)).toBe(false);
  expect(output(peer)).not.toContain("sensitive");
  expect(output(peer)).not.toContain("API key sign-in failed");
});

test("provider setup follows the declaration and excludes mutations on list-only adapters", async () => {
  const method = { account: false, apiKey: true, removable: false };
  const listed = [
    { id: "mistral", ...method },
    { id: "studio", ...method },
    { id: "google", name: "Google Gemini", ...method },
  ];
  const manage = vi.fn(async () => ({ providers: listed }));
  const adapter = adapters[0]!;
  adapters[0] = {
    ...adapter,
    setup: { signIn: { ...adapter.setup!.signIn!, providers: { canAdd: false, manage } } },
  };
  const peer = connect();
  async function providers(agent: string, action: "list" | "remove") {
    const number = ++id;
    peer.request(number, "agents.setupProviders", {
      agent,
      action,
      ...(action === "remove" && { id: "one" }),
    });
    return waitFor(() => {
      const reply = peer.sent.find((m): m is Reply => m.type === "reply" && m.id === number);
      if (!reply) throw new Error("Waiting for provider reply");
      return reply;
    });
  }
  expect((await providers("a", "list")).result).toEqual({
    providers: [
      { id: "mistral", name: "Mistral", ...method },
      { id: "studio", ...method },
      { id: "google", name: "Google Gemini", ...method },
    ],
  });
  expect((await providers("a", "remove")).error?.code).toBe("unsupported");
  expect((await providers("b", "list")).error?.code).toBe("unsupported");
  const run = await begin(peer);
  expect((await providers("a", "list")).error?.code).toBe("setup_busy");
  await call(peer, "Input", { run, text: "done" });
  await done(peer, run);
  expect(manage).toHaveBeenCalledTimes(1);
});

test("setup keys reach the terminal as individual raw key sequences", async () => {
  writeFileSync(
    join(home, "agent"),
    `#!${process.execPath}
process.stdin.setRawMode(true);
console.log("ready");
process.stdin.on("data", chunk => process.stdout.write(chunk.toString("hex")));`,
  );
  const peer = connect();
  const run = await begin(peer);
  await waitFor(() => expect(output(peer)).toContain("ready"));
  let expected = "ready\n";
  for (const [key, sequence] of [
    ["enter", "\r"],
    ["up", "\x1b[A"],
    ["down", "\x1b[B"],
    ["left", "\x1b[D"],
    ["right", "\x1b[C"],
    ["tab", "\t"],
    ["escape", "\x1b"],
  ] as const) {
    await type(peer, { run, key });
    expected += Buffer.from(sequence).toString("hex");
    await waitFor(() => expect(output(peer)).toBe(expected));
  }
  await call(peer, "Stop", { run });
  expect(await done(peer, run)).toMatchObject({ state: "stopped" });
});

function steps(peer: Peer) {
  return peer.sent.flatMap((e) =>
    e.type === "event" && e.name === "agents.setupStep" ? [e.data as SetupStep] : [],
  );
}

test("each question of a sign-in goes to its starter, who answers a choice by its place", async () => {
  writeFileSync(
    join(home, "agent"),
    `#!${process.execPath}
const names = ["Account", "API key"];
let at = 0;
const draw = () => console.log("Choose a method\\n" + names.map((n, i) => (i === at ? "❯ " : "  ") + n).join("\\n"));
process.stdin.setRawMode(true);
draw();
process.stdin.on("data", (chunk) => {
  const typed = chunk.toString();
  if (typed === "q") {
    console.log("Couldn't sign in: stopped by q.");
    process.exit(1);
  }
  if (typed.includes("[B")) at++;
  if (typed.endsWith("\\r")) console.log("\\x1b[3F\\x1b[JPicked " + names[at] + ", enter code ABCD-1234");
});`,
  );
  const handlers = sharedHandlers();
  const peer = connect(handlers);
  const other = connect(handlers);
  const run = await begin(peer);
  const next = (count: number) =>
    waitFor(() => {
      clock.advance(200);
      expect(steps(peer)).toHaveLength(count);
      return steps(peer).at(-1);
    });
  const first = await next(1);
  expect(first).toEqual({
    run,
    step: 1,
    ask: { kind: "choice", question: "Choose a method", options: ["Account", "API key"] },
  });
  expect((await call(peer, "Input", { run, step: 0, choice: 1 })).error?.message).toBe(
    "The question has changed.",
  );
  await call(peer, "Input", { run, step: 1, choice: 1 });
  expect(await next(3)).toEqual({ run, step: 3, code: "ABCD-1234" });
  expect(output(peer)).toContain("Picked API key");
  await type(peer, { run, text: "q", raw: true });
  expect(await done(peer, run)).toMatchObject({ state: "failed" });
  expect(steps(peer).at(-1)).toEqual({ run, step: 4, problem: "Couldn't sign in: stopped by q." });
  expect(steps(other)).toEqual([]);
});

test("a disconnect stops its sign-in while its install continues to an unsuccessful exit", async () => {
  writeFileSync(
    join(home, "install"),
    '#!/bin/bash\necho waiting\nwhile [[ ! -e "$HOME/finish" ]]; do /bin/sleep 0.01; done\nexit 7',
  );
  const handlers = sharedHandlers();
  const owner = connect(handlers);
  const observer = connect(handlers);
  const installing = await begin(owner, install);
  const signingIn = await begin(owner, { ...signIn, agent: "b" });
  await waitFor(() => expect(output(owner)).toMatch(/(?=.*waiting)(?=.*ready)/s));
  owner.connection.closed();
  expect(await done(observer, signingIn)).toMatchObject({ state: "stopped" });
  state = "missing";
  clock.advance(10000);
  writeFileSync(join(home, "finish"), "");
  expect(await done(observer, installing)).toMatchObject({
    state: "failed",
    exitCode: 7,
    check: "missing",
  });
});

test("a UTF-8 character and an address split between PTY reads are delivered intact", async () => {
  program(String.raw`/usr/bin/stty -echo
printf 'visit https://example.org/\xf0\x9f'
read -r answer
printf '\x90\x8b'`);
  const peer = connect();
  const run = await begin(peer);
  await waitFor(() => expect(output(peer)).toContain("example.org/"));
  expect(pieces(peer).every((piece) => piece.link === undefined)).toBe(true);
  await call(peer, "Input", { run, text: "continue" });
  await done(peer, run);
  expect(pieces(peer).at(-1)?.link).toBe("https://example.org/🐋");
});

test("a live install replaces the same unfinished line as a reconnect sees", async () => {
  program(String.raw`wait_for() { while [[ ! -e "$HOME/$1" ]]; do /bin/sleep 0.01; done; }
printf 'begin\nold'
wait_for continue
printf '\rnew\n'
wait_for finish`);
  const handlers = sharedHandlers();
  const owner = connect(handlers);
  const run = await begin(owner, install);
  const live = () =>
    pieces(owner).reduce(
      (text, piece) =>
        (piece.replace ? text.slice(0, text.lastIndexOf("\n") + 1) : text) + piece.text,
      "",
    );
  await waitFor(() => expect(live()).toMatch(/old$/));
  writeFileSync(join(home, "continue"), "");
  await waitFor(() => expect(live()).toMatch(/new\n$/));
  expect((await runs(connect(handlers)))[0]!.text).toBe("begin\nnew\n");
  expect(live()).toBe("begin\nnew\n");
  writeFileSync(join(home, "finish"), "");
  await done(owner, run);
});

test.each([
  ["a sign-in", signIn, "ready", "echo ready; read -r answer"],
  ["an install", install, "missing", "echo ready"],
])(
  "every connection finds the new models as soon as it hears that %s ended, and open sessions take it",
  async (_, params, before, body) => {
    state = before as AgentState;
    program(body);
    const reopened = vi.spyOn(Sessions.prototype, "reopenAgents");
    const names = ["old"];
    adapters[0] = {
      ...adapters[0]!,
      setup: {
        ...setupAdapter.setup!,
        signIn: { ...setupAdapter.setup!.signIn!, providers: undefined },
      },
      capabilities: { ...setupAdapter.capabilities, models: true },
      listModels: async () =>
        names.map((name) => ({
          id: name,
          name,
          description: null,
          default: false,
          thinkingLevels: [],
          defaultThinkingLevel: null,
        })),
    };
    const handlers = sharedHandlers();
    const starter = connect(handlers);
    const other = connect(handlers);
    async function models() {
      const request = ++id;
      other.request(request, "agents.models", { agent: "a" });
      const reply = await waitFor(() => {
        const found = other.sent.find((m): m is Reply => m.type === "reply" && m.id === request);
        if (!found) throw new Error("Waiting for the models");
        return found;
      });
      return (reply.result?.models as { id: string }[] | undefined)?.map((model) => model.id);
    }
    if (before === "ready") expect(await models()).toEqual(["old"]);
    const run = await begin(starter, params);
    names.push("new");
    state = "ready";
    if (params === signIn) {
      expect(await models()).toEqual(["old"]);
      await waitFor(() => expect(output(starter)).toContain("ready"));
      await call(starter, "Input", { run, text: "done" });
    }
    expect(await done(other, run)).toMatchObject({ state: "succeeded" });
    expect(await models()).toEqual(["old", "new"]);
    const [matches] = reopened.mock.lastCall!;
    expect(["a", "b"].map((agent) => matches({ agent } as SessionRecord))).toEqual([true, false]);
    reopened.mockRestore();
  },
);

test("a changed provider reaches every connection and the open sessions, and a list of them none", async () => {
  const reopened = vi.spyOn(Sessions.prototype, "reopenAgents");
  const manage = vi.fn(async () => ({ providers: [] }));
  adapters[0] = {
    ...adapters[0]!,
    setup: {
      ...setupAdapter.setup!,
      signIn: { ...setupAdapter.setup!.signIn!, providers: { canAdd: true, manage } },
    },
  };
  const handlers = sharedHandlers();
  const one = connect(handlers);
  const other = connect(handlers);
  const told = () =>
    other.sent.filter((m) => m.type === "event" && m.name === "agents.modelsChanged");
  state = "signed-out";
  await request(other, "settings.update", { usageSources: { a: true } });
  const usage = () => request(other, "usage.limits", { refresh: true });
  expect((await usage()).agents).toContainEqual(
    expect.objectContaining({ agent: "a", state: "failed" }),
  );
  state = "ready";
  await call(one, "Providers", { agent: "a", action: "list" });
  await waitFor(() => expect(manage).toHaveBeenCalledTimes(1));
  expect(told()).toEqual([]);
  expect(reopened).not.toHaveBeenCalled();
  expect((await usage()).agents).toContainEqual(
    expect.objectContaining({ agent: "a", state: "failed" }),
  );
  one.request(++id, "agents.setupProviders", { agent: "a", action: "remove", id: "one" });
  await waitFor(() => expect(told()).toMatchObject([{ data: { agent: "a" } }]));
  expect(reopened).toHaveBeenCalledTimes(1);
  reopened.mockRestore();
  expect((await usage()).agents).toContainEqual(
    expect.objectContaining({ agent: "a", state: "ok" }),
  );
});

test.each(["sign-in", "variables", "secret"])(
  "Usage retries a signed-out agent immediately after changing %s",
  async (change) => {
    state = "signed-out";
    const peer = connect();
    await request(peer, "settings.update", {
      usageSources: Object.fromEntries(adapters.map((adapter) => [adapter.id, true])),
    });
    const read = () => request(peer, "usage.limits", { refresh: true });
    expect(await read()).toMatchObject({
      agents: expect.arrayContaining([expect.objectContaining({ agent: "a", state: "failed" })]),
    });
    if (change === "sign-in") {
      const run = await begin(peer);
      await waitFor(() => expect(output(peer)).toContain("ready"));
      state = "ready";
      await type(peer, { run, text: "done" });
      expect(await done(peer, run)).toMatchObject({ state: "succeeded" });
    } else {
      state = "ready";
      if (change === "secret")
        await request(peer, "agents.setSecret", {
          agent: "a",
          name: "TOKEN",
          value: "new-test-value",
        });
      else
        await request(peer, "settings.update", {
          agentPreferences: { a: { env: [{ name: "ACCOUNT", value: "new" }] } },
        });
    }
    expect((await read()).agents).toMatchObject([
      { agent: "a", state: "ok" },
      ...adapters.slice(1).map(({ id }) => ({ agent: id, state: "failed" })),
    ]);
  },
);
