import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EventData, type Terminal } from "@whaleshark/protocol";
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { terminalsLogName, terminalsSocketName } from "../terminals/host-protocol.ts";
import { Terminals } from "../terminals/terminals.ts";
import { writeTestShell } from "../terminals/test-shell.ts";
import { HostClient, startHost, until } from "../terminals/test-terminals.ts";
import { TestClock } from "../test-sessions.ts";
import { systemSessionClock } from "../timeline.ts";
import { cancelledText, invalidInputText, ToolCalls } from "./calls.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { TokenStore } from "./tokens.ts";

vi.setConfig({ testTimeout: 30_000 });

const catalogue = catalogueOf(firstTools());
const size = { cols: 80, rows: 24 };
const unused = (): never => {
  throw new Error("Unexpected call");
};

async function startTerminals(clock = systemSessionClock) {
  const root = mkdtempSync(join(tmpdir(), "ws-tools-"));
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: root,
    SHELL: writeTestShell(root),
    WHALESHARK_TERMINAL_HOST: "detached",
  };
  const host = startHost(dataDir, env);
  const ended = () => host.exitCode !== null || host.signalCode !== null;
  const terminals = new Terminals({
    dataDir,
    clock,
    log: () => {},
    folder: async () => root,
    environment: async () => env,
    shell: () => env.SHELL,
    launch: unused,
  });
  const close = async () => {
    terminals.stop();
    if (!ended()) host.kill("SIGCONT");
    if (!ended()) host.kill();
    await until(ended, "the test host to exit");
    rmSync(root, { recursive: true, force: true });
  };
  const log = join(dataDir, terminalsLogName);
  try {
    await until(
      () =>
        existsSync(log) &&
        readFileSync(log, "utf8").includes(`Started the terminal host, pid ${host.pid}`),
      "the test host to listen",
    );
    await terminals.settled();
  } catch (error) {
    await close();
    throw error;
  }
  return { host, dataDir, terminals, clock, close };
}

type Started = Awaited<ReturnType<typeof startTerminals>>;

function toolsOf(started: Started, session: string) {
  const { terminals, clock } = started;
  const logs: string[] = [];
  const loads: string[] = [];
  const calls = new ToolCalls({
    catalogue,
    clock,
    log: (line) => logs.push(line),
    terminals: () => terminals,
    sessions: () => ({
      turnRunning: unused,
      findPage: unused,
      readPage: unused,
      showPage: unused,
      offerBuild: unused,
      showProof: unused,
      addNotice: unused,
      setHold: unused,
      askForApproval: unused,
      askForSecret: unused,
    }),
  });
  const tokens = new TokenStore();
  const { token } = tokens.issue(session, clock.now());
  const call = (name: string, args: object, signal = new AbortController().signal) =>
    calls.call(tokens.find(token)!, { name, args, signal, load: (names) => loads.push(...names) });
  async function result<T = unknown>(name: string, args: object = {}) {
    const reply = await call(name, args);
    if (!("text" in reply)) throw new Error(JSON.stringify(reply));
    expect(Buffer.byteLength(reply.text)).toBeLessThanOrEqual(8192);
    return JSON.parse(reply.text) as T;
  }
  const create = (options: object = {}) => result<{ id: string }>("terminal_create", options);
  const send = async (terminal: string, text: string, enter = true) =>
    (await result<{ offset: number }>("terminal_send", { terminal, text, enter })).offset;
  const wait = (terminal: string, args: object) =>
    result<{ outcome: string; text: string; offset: number }>("terminal_wait", {
      terminal,
      ...args,
    });
  const read = (terminal: string, args: object = {}) =>
    result<{ text: string; linesOmitted: number; offset: number }>("terminal_read", {
      terminal,
      ...args,
    });
  async function printed(id: string, text: string, after = 0) {
    const reply = await wait(id, { for: "text", text, after, timeoutMs: 10_000 });
    expect(reply.outcome).toBe("matched");
    return reply;
  }
  return { ...started, session, logs, loads, call, result, create, send, wait, read, printed };
}

async function setup(clock?: TestClock) {
  const started = await startTerminals(clock);
  onTestFinished(started.close);
  return toolsOf(started, "one");
}

describe("terminal tools on one host", () => {
  let shared: Started;
  let sessions = 0;
  beforeAll(async () => {
    shared = await startTerminals();
  });
  afterAll(() => shared.close());

  function sharedSetup() {
    const tools = toolsOf(shared, `session-${++sessions}`);
    onTestFinished(async () => {
      for (const { id } of shared.terminals.list()) await shared.terminals.close(id);
    });
    return tools;
  }

  test("find_tools loads all five on demand, with strict inputs and permission flags", async () => {
    const { call, loads } = sharedSetup();
    const names = [
      "terminal_list",
      "terminal_create",
      "terminal_send",
      "terminal_read",
      "terminal_wait",
    ];
    await call("find_tools", { query: "terminal" });
    expect(loads.filter((name) => name.startsWith("terminal_")).sort()).toEqual(names.sort());
    for (const name of names) {
      const entry = catalogue.entries.get(name)!;
      expect(entry).toMatchObject({
        core: false,
        needsTurn: false,
        askFirst: ["terminal_create", "terminal_send"].includes(name),
      });
      const args = {
        ...(["terminal_send", "terminal_read", "terminal_wait"].includes(name) && {
          terminal: "t",
        }),
        ...(name === "terminal_send" && { text: "x" }),
        ...(name === "terminal_wait" && { for: "exit" }),
      };
      expect(entry.input.safeParse(args).success).toBe(true);
      expect(entry.input.safeParse({ ...args, session: "other" }).success).toBe(false);
    }
  });

  test("checks the bounds, defaults and wait-specific fields", () => {
    const schema = (name: string) => catalogue.entries.get(name)!.input;
    const create = schema("terminal_create");
    expect(create.parse({})).toEqual({ cols: 120, rows: 30 });
    for (const args of [{ cols: 19 }, { cols: 401 }, { rows: 4 }, { rows: 201 }]) {
      expect(create.safeParse(args).success).toBe(false);
    }
    const terminal = "t";
    const read = schema("terminal_read");
    expect(read.parse({ terminal })).toEqual({ terminal, lines: 50, skip: 0 });
    for (const args of [{ lines: 0 }, { lines: 201 }, { skip: -1 }, { skip: 1000 }]) {
      expect(read.safeParse({ terminal, ...args }).success).toBe(false);
    }
    const wait = schema("terminal_wait");
    const base = { terminal, for: "quiet" };
    expect(wait.parse(base)).toMatchObject({ timeoutMs: 30_000, lines: 30 });
    expect(
      wait.safeParse({ ...base, timeoutMs: 60_000, lines: 200, quietMs: 10_000 }).success,
    ).toBe(true);
    expect(wait.safeParse({ terminal, for: "text", text: "🐋".repeat(200) }).success).toBe(true);
    for (const args of [
      { timeoutMs: 99 },
      { timeoutMs: 60_001 },
      { quietMs: 199 },
      { quietMs: 10_001 },
      { lines: -1 },
      { lines: 201 },
      { after: -1 },
      { for: "exit", quietMs: 200 },
      { for: "text" },
      { for: "text", text: "" },
      { for: "text", text: "x".repeat(201) },
      { text: "x" },
    ]) {
      expect(wait.safeParse({ ...base, ...args }).success).toBe(false);
    }
  });

  test("only the token's session is visible, including terminals the user started", async () => {
    const { terminals, session, call, logs, result, send, wait, read, printed } = sharedSetup();
    const { id } = await terminals.create({ session }, size, "user");
    await printed(id, "ws$ ");
    const other = await terminals.create({ session: "two" }, size, "user");
    const project = await terminals.create({ project: "project" }, size, "user");
    expect(await result("terminal_list")).toEqual({
      terminals: [
        {
          id,
          name: "Terminal 1",
          title: null,
          startedBy: "user",
          state: "running",
          ...size,
          offset: expect.any(Number),
        },
      ],
    });
    const changed: Terminal[] = [];
    terminals.watch((name, data) => {
      if (name === "terminals.changed")
        changed.push((data as EventData<"terminals.changed">).terminal);
    });
    const before = await read(id);
    const { offset } = await result<{ offset: number }>("terminal_send", {
      terminal: id,
      text: "lin",
    });
    expect((await wait(id, { for: "output", after: offset })).outcome).toBe("output");
    expect(offset).toBe(before.offset);
    await printed(id, "lin", offset);
    expect((await read(id)).text).toBe(before.text + " lin");
    const after = await send(id, "es 2");
    expect((await printed(id, "line 2\nws$ ", after)).text).toContain("got lines 2");
    await until(() => changed.some((t) => t.id === id && t.agentInputAt !== null), "agent typing");
    for (const { id: terminal } of [other, project, { id: "missing" }]) {
      for (const [name, args] of [
        ["terminal_send", { text: "private-input" }],
        ["terminal_read", {}],
        ["terminal_wait", { for: "exit" }],
      ] as const) {
        const count = logs.length;
        expect(await call(name, { terminal, ...args })).toEqual({
          error: "not_found: No terminal in this session has that id.",
        });
        expect(logs).toHaveLength(count + 1);
        expect(logs.at(-1)).toMatch(
          new RegExp(`^Tool call in session ${session}: ${name}, error in \\d+ ms: not_found$`),
        );
      }
    }
    expect(logs.join("\n")).not.toContain("private-input");
  });

  test("creates at both size limits and reuses only the oldest exited agent terminal at eight", async () => {
    const { terminals, session, create, call, send, wait, result } = sharedSetup();
    const user = await terminals.create({ session }, size, "user");
    const first = await create();
    expect(first).toMatchObject({ cols: 120, rows: 30, startedBy: "agent", state: "running" });
    const second = await create({ cols: 20, rows: 5 });
    expect(second).toMatchObject({ cols: 20, rows: 5 });
    expect(await create({ cols: 400, rows: 200 })).toMatchObject({ cols: 400, rows: 200 });
    for (let i = 0; i < 4; i++) await create();
    const full = { error: expect.stringMatching(/^too_many_terminals: .*session.*8 terminals/) };
    expect(await call("terminal_create", {})).toEqual(full);
    for (const { id } of [user, second, first]) {
      const after = await send(id, "exit 7");
      expect(await wait(id, { for: "exit", after })).toMatchObject({
        outcome: "exited",
        exit: { code: 7, signal: null },
      });
      if (id === user.id) expect(await call("terminal_create", {})).toEqual(full);
    }
    const replacement = await create();
    const listed = await result<{ terminals: Terminal[] }>("terminal_list");
    const ids = listed.terminals.map((t) => t.id);
    expect(ids).toHaveLength(8);
    expect(ids).toContain(user.id);
    expect(ids).toContain(second.id);
    expect(ids).toContain(replacement.id);
    expect(ids).not.toContain(first.id);
    await send(replacement.id, "exit 0");
    await wait(replacement.id, { for: "exit" });
    const both = await Promise.all([create(), create()]);
    const current = terminals.list({ session }).map((t) => t.id);
    expect(current).toHaveLength(8);
    expect(current).toContain(user.id);
    expect(current).toEqual(expect.arrayContaining(both.map((t) => t.id)));
    expect(current).not.toContain(second.id);
    expect(current).not.toContain(replacement.id);
  });

  test("lists eight exited terminals with the longest four-byte titles within 8 KiB", async () => {
    const { create, send, wait, result } = sharedSetup();
    const title = "🐋".repeat(200);
    for (let i = 0; i < 8; i++) {
      const { id } = await create({ cols: 400, rows: 200 });
      await send(id, `title ${title}\rexit 255`);
      expect(await wait(id, { for: "exit" })).toMatchObject({ outcome: "exited" });
    }
    const listed = await result<{ terminals: Terminal[] }>("terminal_list");
    expect(listed.terminals).toHaveLength(8);
    for (const terminal of listed.terminals) {
      expect(terminal).toMatchObject({ title, exit: { code: 255, signal: null } });
    }
  });

  test("counts sent characters, including supplementary characters, at the limit", async () => {
    const { session, create, send, call, logs } = sharedSetup();
    const { id: terminal } = await create();
    const text = "🐋".repeat(16_384);
    expect(await send(terminal, text)).toBeGreaterThanOrEqual(0);
    for (const invalid of ["", text + "x"]) {
      expect(await call("terminal_send", { terminal, text: invalid })).toEqual({
        error: invalidInputText([{ path: ["text"] }]),
      });
      expect(logs.at(-1)).toMatch(
        new RegExp(
          `^Tool call in session ${session}: terminal_send, refused in \\d+ ms: invalid_params$`,
        ),
      );
    }
  });

  test("reads the screen without escapes or trailing spaces, back to the thousandth line", async () => {
    const { create, printed, read, send } = sharedSetup();
    const { id } = await create();
    await printed(id, "ws$ ");
    await printed(id, "red   \nws$ ", await send(id, "colors"));
    expect(await read(id, { lines: 2 })).toMatchObject({
      text: "red\nws$",
      cursor: { col: 4, row: expect.any(Number) },
      altScreen: false,
      state: "running",
      linesOmitted: 0,
      more: true,
      offset: expect.any(Number),
    });
    await printed(id, "line 1100\nws$ ", await send(id, "lines 1100"));
    expect(await read(id, { lines: 2, skip: 1 })).toMatchObject({
      text: "line 1099\nline 1100",
      more: true,
    });
    expect(await read(id, { lines: 200, skip: 999 })).toMatchObject({
      text: "line 102",
      more: false,
    });
    await printed(id, "on the alternate screen", await send(id, "alternate"));
    expect(await read(id)).toMatchObject({
      altScreen: true,
      text: expect.stringContaining("on the alternate screen"),
    });
  });

  test("pages through omitted lines and cuts one oversized line on a Unicode boundary", async () => {
    const { create, printed, send, read, wait } = sharedSetup();
    const { id } = await create({ cols: 400 });
    const row = '"é\\'.repeat(120);
    await printed(id, "ws$ ");
    const after = await send(id, `wide ${row}`);
    const prompt = `${row.slice(-30)}\nws$ `;
    const held = await printed(id, prompt, after);
    expect(held.text).not.toContain("row 199");
    const release = await send(id, "continue");
    const { offset } = await printed(id, prompt, release);
    const page = await read(id, { lines: 200, skip: 1 });
    const kept = page.text.split("\n");
    expect(kept.at(-1)).toBe(`row 199 ${row}`);
    expect(page.linesOmitted).toBeGreaterThan(0);
    expect(page.linesOmitted + kept.length).toBe(200);
    expect((await read(id, { lines: 1, skip: 1 + kept.length })).text).toBe(
      `row ${page.linesOmitted - 1} ${row}`,
    );
    const waited = await wait(id, { for: "output", after: offset - 1, lines: 200 });
    expect(waited.text).toBe(page.text + "\nws$");
    await printed(id, "\u{1D167}ws$ ", await send(id, "combining"));
    for (const screen of [await read(id), await wait(id, { for: "output", after })]) {
      expect(screen).toMatchObject({ cut: true });
      expect(screen.text).toMatch(/^x\u{1D167}+$/u);
      expect(Buffer.byteLength(screen.text)).toBeGreaterThan(7900);
    }
  });

  test("waits across output chunks, excludes earlier text and rejects future offsets", async () => {
    const { create, printed, call, send, wait } = sharedSetup();
    const { id } = await create();
    await printed(id, "ws$ ");
    const after = await send(id, "split");
    await printed(id, "frag", after);
    const matched = printed(id, "fragment", after);
    await send(id, "\u0004", false);
    const found = await matched;
    expect(found.text).toContain("fragment");
    const unmatched = [
      { text: "Fragment", after },
      { text: "fragment" },
      { text: "fragment", after: found.offset, lines: 0 },
    ];
    expect(
      await Promise.all(
        unmatched.map((args) => wait(id, { for: "text", timeoutMs: 100, ...args })),
      ),
    ).toMatchObject([
      { outcome: "timed_out" },
      { outcome: "timed_out" },
      { outcome: "timed_out", text: "" },
    ]);
    expect(await wait(id, { for: "quiet", after, quietMs: 200, timeoutMs: 60_000 })).toMatchObject({
      outcome: "quiet",
    });
    expect(
      await call("terminal_wait", { terminal: id, for: "output", after: Number.MAX_SAFE_INTEGER }),
    ).toEqual({ error: invalidInputText([{ path: ["after"] }]) });
  });

  test("continuous output times out with the latest screen, then Ctrl+C stops it", async () => {
    const { create, send, wait, printed, call } = sharedSetup();
    const { id } = await create();
    await printed(id, "ws$ ");
    const after = await send(id, "flood");
    await printed(id, "yyyyy", after);
    expect(await wait(id, { for: "quiet", quietMs: 200, timeoutMs: 500, after })).toMatchObject({
      outcome: "timed_out",
      text: expect.stringContaining("yyyyy"),
    });
    const interrupt = await send(id, "\u0003", false);
    expect(await wait(id, { for: "exit", after: interrupt, timeoutMs: 10_000 })).toMatchObject({
      outcome: "exited",
    });
    expect(await call("terminal_send", { terminal: id, text: "x" })).toMatchObject({
      error: expect.stringMatching(/^terminal_exited:/),
    });
  });
});

describe("terminal tools on a host of their own", () => {
  test("a cancelled create that times out before the host resumes leaves no shell there", async () => {
    const clock = new TestClock();
    const { host, terminals, dataDir, create, call, printed } = await setup(clock);
    const { id } = await create();
    await printed(id, "ws$ ");
    host.kill("SIGSTOP");
    const controller = new AbortController();
    const pending = call("terminal_create", {}, controller.signal);
    await until(() => clock.pending > 0, "the create at the host");
    controller.abort();
    expect(await pending).toEqual({ error: cancelledText });
    clock.advance(5000);
    expect(await call("terminal_create", {})).toMatchObject({
      error: expect.stringMatching(/^terminals_unavailable:/),
    });
    host.kill("SIGCONT");
    await terminals.read(id, 1);
    const next = await create();
    terminals.stop();
    const client = await HostClient.connect(join(dataDir, terminalsSocketName));
    onTestFinished(() => client.close());
    expect((await client.hello()).terminals.map((t) => t.id)).toEqual([id, next.id]);
  });

  test("a lost host ends output, quiet and text waits with and without a screen", async () => {
    const { host, create, printed, call } = await setup();
    const { id: terminal } = await create();
    await printed(terminal, "ws$ ");
    const waits = (lines: number) =>
      [{ for: "quiet", quietMs: 200 }, { for: "text", text: "never" }, { for: "output" }].map(
        (args) => call("terminal_wait", { terminal, timeoutMs: 500, lines, ...args }),
      );
    const pending = waits(30);
    await new Promise((resolve) => setImmediate(resolve));
    host.kill();
    const results = [...(await Promise.all(pending)), ...(await Promise.all(waits(0)))];
    for (const reply of results) {
      expect(reply).toEqual({ text: expect.any(String) });
      if ("text" in reply)
        expect(JSON.parse(reply.text)).toMatchObject({ outcome: "lost", text: "" });
    }
  });

  test("a text wait omits the finished screen at the one minute deadline", async () => {
    const clock = new TestClock();
    const { create, printed, send, wait } = await setup(clock);
    const { id } = await create();
    await printed(id, "ws$ ");
    const pending = wait(id, { for: "text", text: "never", timeoutMs: 60_000 });
    await until(() => clock.pending > 0, "the wait timer");
    await send(id, "exit 5");
    const exited = await wait(id, { for: "exit" });
    expect(exited.text).toContain("got exit 5");
    await until(() => clock.pending === 1, "only the text wait to remain");
    clock.advance(60_000);
    expect(await pending).toEqual({ outcome: "timed_out", offset: exited.offset, text: "" });
  });

  test("the screen read stays within one minute for a one minute wait", async () => {
    const clock = new TestClock();
    const { host, create, printed, wait } = await setup(clock);
    const { id } = await create();
    const { offset } = await printed(id, "ws$ ");
    host.kill("SIGSTOP");
    const reply = vi.fn();
    const pending = wait(id, { for: "output", timeoutMs: 60_000 }).then(reply, reply);
    await until(() => clock.pending > 0, "the wait timer");
    clock.advance(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(reply).toHaveBeenCalledWith({ outcome: "timed_out", offset, text: "" });
    expect(clock.pending).toBe(0);
    await pending;
  });
});
