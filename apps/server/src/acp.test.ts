import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { AgentAdapter, AdapterEvent, AdapterSession, AdapterTools } from "./adapter.ts";
import {
  acpAdapter,
  clientCapabilities,
  locateProgram,
  requestMs,
  type AcpProgram,
} from "./acp.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { closingText } from "./acp-stand-in-scripts.ts";
import { acpTexts } from "./acp-texts.ts";
import { antigravity } from "./antigravity.ts";
import { agentMode, copilot } from "./copilot.ts";
import { AcpLink } from "./acp-stream.ts";
import { AgentModels, listModelsMs } from "./agent-models.ts";
import { AgentProcess } from "./agent-process.ts";
import { grok } from "./grok.ts";
import { formatVersion, readExitCode, readProgramVersion, type Version } from "./agent-versions.ts";
import { conversationHooks, acpTest } from "./test-acp-hooks.ts";
import { TestClock } from "./test-sessions.ts";
import {
  acpOldStandInVersion,
  acpStandIn,
  acpStandInVersion,
  acpVersions,
  grokStandInVersion,
  toolsHooks,
  type AcpStandInCapability,
} from "./test-setups.ts";

let root: string;
let onPath: string;
let home: string;
let native: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-acp-"));
  onPath = join(root, "bin");
  home = join(root, "home");
  native = join(home, ".local", "bin");
  project = join(root, "project");
  mkdirSync(onPath);
  mkdirSync(native, { recursive: true });
  mkdirSync(project);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function install(folder: string, file: string, body = "#!/bin/sh\n"): string {
  const path = join(folder, file);
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
}

class CountingClock extends TestClock {
  started = 0;

  override setTimeout(callback: () => void, ms: number): unknown {
    this.started++;
    return super.setTimeout(callback, ms);
  }
}

const hookSets: readonly AcpHooks[] = [antigravity, acpTest];

const minimumOf = (hooks: AcpHooks) =>
  formatVersion(
    (acpVersions as Readonly<Record<string, Version>>)[hooks.minimumVersion] as Version,
  );

const env = () => ({ PATH: `${onPath}:${process.env.PATH ?? ""}`, HOME: home });

describe.each([...hookSets, copilot])("finding the program of $name", (hooks) => {
  const file = hooks.program.file;

  test("a program on the PATH is found", () => {
    const path = install(onPath, file);
    expect(locateProgram(hooks, { PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program only in ~/.local/bin is found, though the PATH does not hold it", () => {
    const path = install(native, file);
    expect(locateProgram(hooks, { PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
    expect(locateProgram(hooks, { HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program in a folder of the hook set's own is found after the other two", () => {
    const own = join(root, "own");
    mkdirSync(own);
    const own_hooks = { ...hooks, program: { file, folders: [own] } };
    const path = install(own, file);
    expect(locateProgram(own_hooks, { PATH: onPath, HOME: home })).toEqual({
      command: path,
      args: [],
    });
    const later = install(native, file);
    expect(locateProgram(own_hooks, { PATH: onPath, HOME: home })?.command).toBe(later);
  });

  test("a program in none of them is not found", () => {
    expect(locateProgram(hooks, { PATH: onPath, HOME: home })).toBeUndefined();
  });

  test("a folder with the program's name, or a file that is not executable, does not count", () => {
    mkdirSync(join(onPath, file));
    writeFileSync(join(native, file), "#!/bin/sh\n");
    chmodSync(join(native, file), 0o644);
    expect(locateProgram(hooks, { PATH: onPath, HOME: home })).toBeUndefined();
  });

  test("a program on the PATH comes before one in ~/.local/bin, and an earlier PATH folder before a later", () => {
    install(native, file);
    const second = join(root, "second");
    mkdirSync(second);
    install(second, file);
    const first = install(onPath, file);
    expect(locateProgram(hooks, { PATH: `${onPath}:${second}`, HOME: home })?.command).toBe(first);
    expect(locateProgram(hooks, { PATH: `${second}:${onPath}`, HOME: home })?.command).toBe(
      join(second, file),
    );
  });
});

describe("the adapter's members", () => {
  test.each([...hookSets, copilot])(
    "$name offers its modes in ladder order, with only full access enforced by the app",
    async (hooks) => {
      const adapter = acpAdapter(hooks, { versions: acpVersions, locate: () => undefined });
      expect(adapter.id).toBe(hooks.id);
      expect(adapter.name).toBe(hooks.name);
      expect(adapter.permissionModes).toEqual([
        ...(hooks === antigravity
          ? [
              { mode: "accept-edits", enforcedBy: "agent" },
              { mode: "auto", enforcedBy: "agent" },
            ]
          : []),
        ...(hooks === copilot
          ? [
              { mode: "ask", enforcedBy: "agent" },
              { mode: "auto", enforcedBy: "agent" },
              { mode: "full-access", enforcedBy: "agent" },
            ]
          : [{ mode: "full-access", enforcedBy: "app" }]),
      ]);
      expect(adapter.capabilities).toEqual({
        models: hooks === antigravity || hooks === copilot,
        compact: hooks === copilot,
        contextUsage: hooks === antigravity || hooks === copilot,
        limits: hooks === copilot || hooks === antigravity,
        limitStop: false,
        spendReset: false,
        subagents: false,
        stopSubagent: false,
        relayedServers: false,
        steer: false,
        commands: hooks === copilot,
        images: hooks === antigravity,
        files: false,
        audio: false,
      });
      expect(adapter.tools).toBeUndefined();
      expect(adapter).not.toHaveProperty("title");
      if (hooks === copilot || hooks === antigravity)
        expect(adapter).toHaveProperty("readLimits", expect.any(Function));
      else expect(adapter).not.toHaveProperty("readLimits");
      expect(adapter).not.toHaveProperty("spendReset");
      const listing = adapter.listModels({ env: {}, signal: new AbortController().signal });
      if (hooks === antigravity || hooks === copilot)
        await expect(listing).rejects.toThrow(/could not list/);
      else expect(await listing).toEqual([]);
    },
  );

  test("a hook set whose minimum version has no entry is refused at construction", () => {
    const entry = new RegExp(`no entry ${acpTest.minimumVersion}`, "u");
    expect(() => acpAdapter(acpTest)).toThrow(entry);
    expect(() => acpAdapter(acpTest, { versions: {} })).toThrow(entry);
    expect(() => acpAdapter(antigravity)).not.toThrow();
  });
});

describe("the check of Antigravity", () => {
  const hooks = antigravity;
  const signal = () => new AbortController().signal;

  function checker(program: AcpProgram | undefined, clock = new TestClock()) {
    const adapter = acpAdapter(hooks, { locate: () => program, clock, versions: acpVersions });
    return { clock, check: (abort = signal()) => adapter.check({ env: env(), signal: abort }) };
  }

  const name = hooks.name;

  test("no program is missing", async () => {
    expect(await checker(undefined).check()).toEqual({
      state: "missing",
      version: null,
      message: acpTexts.missing(name),
    });
  });

  test("the minimum version is ready, and a newer one too", async () => {
    const found = await checker(acpStandIn()).check();
    expect(found).toEqual({ state: "ready", version: acpStandInVersion });
    expect(await checker(acpStandIn({ version: "9.0.1" })).check()).toEqual({
      state: "ready",
      version: "9.0.1",
    });
  });

  test("an older version is outdated, naming both", async () => {
    const result = await checker(acpStandIn({ version: acpOldStandInVersion })).check();
    const minimum = minimumOf(hooks);
    expect(result).toEqual({
      state: "outdated",
      version: acpOldStandInVersion,
      message: acpTexts.outdated(name, acpOldStandInVersion, minimum),
    });
    expect(result).toMatchObject({
      message: expect.stringContaining(`${acpOldStandInVersion} is older than ${minimum}`),
    });
  });

  test("a version that cannot be read is unknown", async () => {
    expect(await checker(acpStandIn({ version: "unreadable" })).check()).toEqual({
      state: "unknown",
      version: null,
      message: acpTexts.unknownVersion(name),
    });
  });

  test("a version that does not come in 10 seconds is unknown, and its program is ended", async () => {
    const made = checker(acpStandIn({ version: "hang" }));
    const result = made.check();
    made.clock.advance(10_000);
    expect(await result).toEqual({
      state: "unknown",
      version: null,
      message: acpTexts.unknownVersion(name),
    });
  });

  test("an aborted check gives unknown at once", async () => {
    const controller = new AbortController();
    const made = checker(acpStandIn({ version: "hang" }));
    const result = made.check(controller.signal);
    controller.abort();
    expect(await result).toMatchObject({ state: "unknown", version: null });
  });

  test("exit code 0 of the sign-in check is ready, and what it printed shows nowhere", async () => {
    const result = await checker(acpStandIn()).check();
    expect(result).toEqual({ state: "ready", version: acpStandInVersion });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  test("exit code 1 is signed out", async () => {
    const result = await checker(acpStandIn({ signInExit: 1 })).check();
    expect(result).toEqual({
      state: "signed-out",
      version: acpStandInVersion,
      message: acpTexts.signedOut(name),
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  test("any other code, a program that cannot run and a hang are unknown", async () => {
    const result = await checker(acpStandIn({ signInExit: 2 })).check();
    expect(result).toEqual({
      state: "unknown",
      version: acpStandInVersion,
      message: `Whaleshark could not tell whether you are signed in to ${name}. Check that \`${[hooks.program.file, ...(hooks.signedIn?.args ?? [])].join(" ")}\` runs, then check again.`,
    });
    const clock = new CountingClock();
    const made = checker(acpStandIn({ signInExit: "hang" }), clock);
    const hung = made.check();
    await vi.waitFor(() => expect(clock.started).toBe(2));
    expect(clock.pending).toBe(1);
    clock.advance(10_000);
    expect(await hung).toMatchObject({ state: "unknown", version: acpStandInVersion });
  });

  test("the sign-in check gives the program nowhere to print to", async () => {
    const body = `#!/bin/sh
if [ "$1" = "--version" ]; then echo 9.9.9; exit; fi
[ /dev/stdout -ef /dev/null ] && [ /dev/stderr -ef /dev/null ] || exit 7
`;
    const program = { command: install(onPath, "silent", body), args: [] };
    expect(await checker(program).check()).toEqual({ state: "ready", version: "9.9.9" });
  });
});

test("the check of ACP test agent is ready once the version is good, whatever the sign-in exit is", async () => {
  const adapter = acpAdapter(acpTest, {
    locate: () => acpStandIn({ signInExit: 1 }),
    clock: new TestClock(),
    versions: acpVersions,
  });
  expect(await adapter.check({ env: env(), signal: new AbortController().signal })).toEqual({
    state: "ready",
    version: acpStandInVersion,
  });
});

interface Opened {
  session: AdapterSession;
  events: AdapterEvent[];
  logs: string[];
  drops: string[];
  raw: string[];
  clock: TestClock;
  folder: string;
}

interface OpenOptions {
  mode?: "auto" | "accept-edits";
  model?: string;
  thinkingLevel?: string;
  tools?: AdapterTools;
  reference?: string;
  trusted?: boolean;
  program?: AcpProgram | undefined;
  clock?: TestClock;
  startScript?: string;
  hooks?: AcpHooks;
  folder?: string;
  onLog?: (line: string) => void;
}

const sessions: AdapterSession[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});

async function openWith(
  hooks: AcpHooks,
  options: OpenOptions = {},
): Promise<Opened & { adapter: AgentAdapter }> {
  const clock = options.clock ?? new TestClock();
  const program = "program" in options ? options.program : acpStandIn();
  const adapter = acpAdapter(hooks, { locate: () => program, clock, versions: acpVersions });
  const folder = options.folder ?? join(project, `s${sessions.length}`);
  mkdirSync(folder, { recursive: true });
  if (options.startScript !== undefined) {
    writeFileSync(join(folder, "stand-in-script"), options.startScript);
  }
  const events: AdapterEvent[] = [];
  const logs: string[] = [];
  const drops: string[] = [];
  const raw: string[] = [];
  const session = await adapter.open({
    sessionId: `s${sessions.length}`,
    folder,
    mode: options.mode ?? (hooks.opening ? "auto" : hooks.permissionOption ? "ask" : "full-access"),
    model: options.model ?? null,
    thinkingLevel: options.thinkingLevel ?? null,
    trusted: options.trusted ?? true,
    tools: options.tools,
    reference: options.reference,
    report: (event) => events.push(event),
    drop: (reason) => drops.push(reason),
    rawLog: (text) => raw.push(text),
    log: (line) => {
      logs.push(line);
      options.onLog?.(line);
    },
    env: { PATH: process.env.PATH ?? "", HOME: home },
    processes: { add: () => {}, remove: () => {} },
  });
  sessions.push(session);
  return { adapter, session, events, logs, drops, raw, clock, folder };
}

const wait = { timeout: 20_000 };

function turnEnd(run: Opened, since = 0) {
  return vi.waitFor(() => {
    const found = run.events.slice(since).find((event) => event.type === "turn-ended");
    expect(found).toBeDefined();
    return found as AdapterEvent;
  }, wait);
}

test("cost is opt-in, independent of context and flushed before exit", async () => {
  const plain = await openWith(acpTest);
  await plain.session.startTurn("usage-cost 1", []);
  await turnEnd(plain);
  expect(plain.events.some((event) => event.type === "usage")).toBe(false);
  const cost = await openWith({ ...acpTest, reportsCost: true });
  await cost.session.startTurn("usage-cost 2 exit", []);
  await vi.waitFor(() => expect(cost.events.at(-1)?.type).toBe("exited"), wait);
  expect(
    cost.events.filter((event) => event.type === "usage" || event.type === "context"),
  ).toMatchObject([{ type: "usage", cost: 2000000, model: null }]);
  const both = await openWith({ ...acpTest, reportsCost: true, contextUsage: true });
  await both.session.startTurn("usage invalid", []);
  await turnEnd(both);
  expect(both.events.filter((event) => event.type === "context").at(-1)).toMatchObject({
    used: 4,
    limit: 5,
  });
  expect(both.events.filter((event) => event.type === "usage")).toMatchObject([{ cost: 300000 }]);
});

const agentTexts = (run: Opened) =>
  run.events.flatMap((event) =>
    event.type === "item-added" && event.content.kind === "agent"
      ? [String(event.content.text)]
      : [],
  );

function failure(run: Opened, text: string) {
  return Promise.resolve(run.session.startTurn(text, [])).then(
    () => undefined,
    (error: unknown) => (error as Error).message,
  );
}

describe("opening a session of Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  test("a program that is not found fails the open with the text, and starts nothing", async () => {
    await expect(openWith(hooks, { program: undefined })).rejects.toThrow(
      acpTexts.notInstalled(name),
    );
  });

  test("a project that is not trusted fails the open, and the program is not run at all", async () => {
    const marker = join(root, "ran");
    const program = {
      command: install(onPath, "fake", `#!/bin/sh\ntouch ${marker}\necho 1.5.29\n`),
      args: [],
    };
    await expect(openWith(hooks, { program, trusted: false })).rejects.toThrow(
      acpTexts.untrusted(name),
    );
    expect(existsSync(marker)).toBe(false);
  });

  test("a folder that is not there fails the open", async () => {
    const adapter = acpAdapter(hooks, { locate: () => acpStandIn(), versions: acpVersions });
    await expect(
      adapter.open({
        sessionId: "s",
        folder: join(root, "nowhere"),
        trusted: true,
        env: env(),
      } as unknown as Parameters<AgentAdapter["open"]>[0]),
    ).rejects.toThrow("Cannot start the agent in");
  });

  test("an older version fails the open naming both versions, a newer one does not", async () => {
    const minimum = minimumOf(hooks);
    await expect(
      openWith(hooks, { program: acpStandIn({ version: acpOldStandInVersion }) }),
    ).rejects.toThrow(acpTexts.tooOld(name, acpOldStandInVersion, minimum));
    await expect(
      openWith(hooks, { program: acpStandIn({ version: "9.9.9" }) }),
    ).resolves.toBeDefined();
  });

  test("a version that cannot be read, or that does not come in 10 seconds, fails the open", async () => {
    await expect(
      openWith(hooks, { program: acpStandIn({ version: "unreadable" }) }),
    ).rejects.toThrow(acpTexts.unreadableVersion(name));
    const clock = new TestClock();
    const opening = openWith(hooks, { program: acpStandIn({ version: "hang" }), clock });
    await vi.waitFor(() => expect(clock.pending).toBe(1));
    clock.advance(10_000);
    await expect(opening).rejects.toThrow(acpTexts.unreadableVersion(name));
  });

  test("it logs one line with the id, the version and the path, and no command line", async () => {
    const program = acpStandIn({ version: "3.2.1" });
    const run = await openWith(hooks, { program });
    expect(run.logs).toEqual([
      `Starting ${hooks.id} 3.2.1 at ${program.command} for session s${sessions.length - 1}`,
    ]);
    expect(run.logs.join("\n")).not.toContain("--disable-sigusr1");
  });

  test("no process starts before the first turn", async () => {
    const run = await openWith(hooks);
    expect(run.logs.some((line) => line.includes("Started the agent process"))).toBe(false);
    await run.session.close();
    expect(run.events).toEqual([{ type: "exited", code: null, signal: null }]);
  });
});

describe("the client's offer to Antigravity", () => {
  const hooks = antigravity;
  test("initialize carries the protocol version, the client information and exactly the capabilities", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("env", []);
    await turnEnd(run);
    const [text] = agentTexts(run);
    const line = (text ?? "").split("\n").find((each) => each.startsWith("initialize: "));
    const params = JSON.parse((line ?? "").slice("initialize: ".length)) as Record<string, unknown>;
    expect(params).toEqual({
      protocolVersion: 1,
      clientInfo: {
        name: "whaleshark",
        title: "Whaleshark",
        version: expect.stringMatching(/^\d+\.\d+\.\d+/u),
      },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: false },
        session: { notices: {}, compaction: {} },
        elicitation: { form: {} },
      },
    });
    expect(clientCapabilities).toEqual(params.clientCapabilities);
  });

  test("the process runs in the session's folder with the hook set's arguments only", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("env", []);
    await turnEnd(run);
    const [text] = agentTexts(run);
    expect(text).toContain(`cwd: ${run.folder}`);
    expect(text).toContain(`args: ${hooks.args.join(" ")}\n`);
  });

  test("the mode is the hook set's full-access base", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("env", []);
    await turnEnd(run);
    expect(agentTexts(run)[0]).toContain(`mode: ${hooks.fullAccessBase}`);
  });

  test("the agent's mode is set through its modes when it reports no config option", async () => {
    const run = await openWith(hooks, {
      program: acpStandIn({ capabilities: ["resume", "modes-only"] }),
    });
    await run.session.startTurn("env", []);
    await turnEnd(run);
    expect(agentTexts(run)[0]).toContain(`mode: ${hooks.fullAccessBase}`);
  });
});

const sent = (run: Opened, method: string) =>
  run.raw.filter(
    (entry) => entry.startsWith("to the agent: ") && entry.includes(`"method":"${method}"`),
  );

const muteLater = {
  startScript: "mute-later",
  program: acpStandIn({ capabilities: ["resume"] }),
};

const turnEnds = (run: Opened) => run.events.filter((event) => event.type === "turn-ended");

const exits = (run: Opened) => run.events.filter((event) => event.type === "exited");

const itemsOf = (run: Opened, kind: string) =>
  run.events.flatMap((event) =>
    event.type === "item-added" && event.content.kind === kind ? [event.content] : [],
  );

describe("a turn of Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  test("the reference is reported once, with the session's id, and the exit once after a close", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("default", []);
    expect((await turnEnd(run)).type).toBe("turn-ended");
    await run.session.startTurn("default", []);
    await vi.waitFor(
      () => expect(run.events.filter((e) => e.type === "turn-ended")).toHaveLength(2),
      wait,
    );
    const references = run.events.filter((event) => event.type === "reference");
    expect(references).toHaveLength(1);
    expect(references[0]).toMatchObject({
      reference: expect.stringMatching(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u),
    });
    expect(run.events.filter((e) => e.type === "turn-ended")).toEqual([
      { type: "turn-ended", outcome: "done" },
      { type: "turn-ended", outcome: "done" },
    ]);
    expect(exits(run)).toEqual([]);
    await run.session.close();
    await run.session.close();
    expect(exits(run)).toHaveLength(1);
  });

  test("the first message of a turn is shown with the hook set's name as its author", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("default", []);
    await turnEnd(run);
    expect(itemsOf(run, "agent")[0]).toMatchObject({
      author: name,
      model: hooks === antigravity ? "Model gemini-4-neon" : null,
      streaming: true,
    });
  });

  test("a turn that ends the process by itself reports the exit once, after the turn's end", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("exit", []);
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(
      run.events
        .map((event) => event.type)
        .filter((type) => type !== "item-added" && type !== "text-appended"),
    ).toEqual(["reference", "turn-ended", "exited"]);
    await run.session.close();
    expect(exits(run)).toHaveLength(1);
  });

  test("a crash reports the exit with its code and no turn end, and the next turn is refused", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("crash", []);
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(exits(run)[0]).toEqual({ type: "exited", code: 1, signal: null });
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
    expect(await failure(run, "default")).toBe(acpTexts.didNotStart(name));
  });

  test("an exit between turns is reported as soon as the process has ended, so that no turn can start in between", async () => {
    let reported: number | undefined;
    const run = await openWith(hooks, {
      onLog: (line) => {
        if (line.includes(" ended with ")) queueMicrotask(() => (reported = exits(run).length));
      },
    });
    await run.session.startTurn("exit", []);
    await vi.waitFor(() => expect(reported).toBeDefined(), wait);
    expect(reported).toBe(1);
  });

  test("a crash during an edit that has no diff yet adds the edit before the exit", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("crash edit", []);
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(run.events.slice(-2)).toMatchObject([
      { type: "item-added", content: { tool: { kind: "other" }, status: "running" } },
      { type: "exited" },
    ]);
  });

  test("updates after the turn's end are not shown, and one line counts them", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("late marked", []);
    await turnEnd(run);
    await vi.waitFor(
      () => expect(run.drops).toEqual(["a line from the agent that is not JSON"]),
      wait,
    );
    await run.session.startTurn("history", []);
    await vi.waitFor(
      () => expect(run.events.filter((e) => e.type === "turn-ended")).toHaveLength(2),
      wait,
    );
    expect(agentTexts(run).join("")).not.toContain("Late chunk");
    expect(run.logs.filter((line) => line.includes("came after the turn ended"))).toEqual([
      expect.stringMatching(
        /^2 updates came after the turn ended and were dropped in session s\d+$/u,
      ),
    ]);
  });

  test("updates written after a turn's end never enter the next turn, though its prompt waits already", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("late", []);
    await turnEnd(run);
    const since = run.events.length;
    await run.session.startTurn("history", []);
    await turnEnd(run, since);
    expect(JSON.stringify(run.events)).not.toContain("Late chunk");
    expect(agentTexts(run)).toEqual(["The turn is over.", "Earlier turns in this session: 1."]);
    expect(run.logs.filter((line) => line.startsWith("2 updates came after"))).toHaveLength(1);
  });

  test("an agent that answers nothing between two turns holds the second for 1 second, and is not asked again", async () => {
    const clock = new CountingClock();
    const run = await openWith(hooks, { ...muteLater, clock });
    await run.session.startTurn("history", []);
    await turnEnd(run);
    const started = clock.started;
    const second = run.session.startTurn("history", []);
    await vi.waitFor(() => expect(clock.started).toBe(started + 1), wait);
    clock.advance(999);
    expect(clock.pending).toBe(1);
    expect(sent(run, "session/prompt")).toHaveLength(1);
    clock.advance(1);
    await second;
    await vi.waitFor(() => expect(agentTexts(run)).toHaveLength(2), wait);
    await vi.waitFor(() => expect(turnEnds(run)).toHaveLength(2), wait);
    await run.session.startTurn("history", []);
    await vi.waitFor(() => expect(turnEnds(run)).toHaveLength(3), wait);
    expect(clock.started).toBe(started + 1);
  });

  test("a stop between two turns sends no prompt for the second and ends it as interrupted, and a close ends nothing", async () => {
    const clock = new TestClock();
    const run = await openWith(hooks, { ...muteLater, clock });
    await run.session.startTurn("history", []);
    await turnEnd(run);
    const since = run.events.length;
    const second = run.session.startTurn("history", []);
    await vi.waitFor(() => expect(clock.pending).toBe(1), wait);
    run.session.interrupt();
    clock.advance(1_000);
    await second;
    expect(run.events.slice(since)).toEqual([{ type: "turn-ended", outcome: "interrupted" }]);
    expect(sent(run, "session/prompt")).toHaveLength(1);
    expect(sent(run, "session/cancel")).toEqual([]);

    const other = await openWith(hooks, { ...muteLater, clock });
    await other.session.startTurn("history", []);
    await turnEnd(other);
    const waiting = other.session.startTurn("history", []);
    await vi.waitFor(() => expect(clock.pending).toBe(1), wait);
    await other.session.close();
    await waiting;
    expect(sent(other, "session/prompt")).toHaveLength(1);
    expect(turnEnds(other)).toHaveLength(1);
  });

  test("updates of another session show nothing", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("subagent", []);
    await turnEnd(run);
    expect(
      run.events.filter((event) => event.type.startsWith("item") || event.type === "text-appended"),
    ).toEqual([]);
  });

  test.each([
    ["max_tokens", acpTexts.maxTokens],
    ["refusal", acpTexts.refusal],
    ["max_turn_requests", acpTexts.maxTurnRequests],
    ["something_new", acpTexts.unknownStopReason],
  ])("the stop reason %s fails the turn with its text", async (reason, text) => {
    const run = await openWith(hooks);
    await run.session.startTurn(`reasons ${reason}`, []);
    expect(await turnEnd(run)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: text(name),
    });
  });

  test("an error answer to the prompt fails the turn with the agent's text, and the sign-in error with the sign-in text", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("prompt-error", []);
    expect(await turnEnd(run)).toMatchObject({
      outcome: "failed",
      error: "The stand-in failed on purpose",
    });
    await run.session.startTurn("prompt-error auth", []);
    await vi.waitFor(
      () => expect(run.events.filter((e) => e.type === "turn-ended")).toHaveLength(2),
      wait,
    );
    expect(run.events.filter((e) => e.type === "turn-ended")[1]).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: acpTexts.signedOutTurn(name),
    });
  });

  test("a line that is not JSON, an unknown id and a 17 MiB line each drop, the file write is refused, and the turn goes on", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("malformed", []);
    expect(await turnEnd(run)).toEqual({ type: "turn-ended", outcome: "done" });
    expect(agentTexts(run)).toEqual([
      "Only this message is valid.",
      "The file write was answered with -32601.",
    ]);
    expect(run.drops).toHaveLength(5);
    expect(run.drops).toContain("a line from the agent that is not JSON");
    expect(run.drops).toContain("a line from the agent over 16 MiB");
    expect(run.drops).toContain("a response to a request that was not sent or is answered already");
    expect(run.logs.filter((line) => line.includes("Refused a request"))).toHaveLength(1);
    expect(run.raw).toContain("(a line over 16 MiB was left out)");
  });
});

describe("permission requests to Antigravity", () => {
  const hooks = antigravity;
  test("a request with an allow-once option is answered with it", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("ask", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual([acpTextsAsked("allow_once")]);
    expect(itemsOf(run, "notice")).toEqual([]);
  });

  test("the option is chosen by its kind, not by its place or its name", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("ask allow_always,reject_always,reject_once,allow_once", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual([acpTextsAsked("allow_once")]);
  });

  test.each([
    ["allow_once:shared,allow_always:shared,reject_once", "reject_once"],
    ["allow_once:shared,allow_always:shared", "cancelled"],
    ["allow_always,reject_once:shared,reject_always:shared", "cancelled"],
  ])("an option whose id another one has too is never chosen: %s", async (options, chosen) => {
    const run = await openWith(hooks);
    await run.session.startTurn(`ask ${options}`, []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual([acpTextsAsked(chosen)]);
  });

  test("a request of another session is cancelled, with no notice", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("ask allow_once,reject_once elsewhere", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual([acpTextsAsked("cancelled")]);
    expect(itemsOf(run, "notice")).toEqual([]);
  });

  test("a request that comes after the agent answered a stop is cancelled", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("ask-after-answer", []);
    await vi.waitFor(() => expect(agentTexts(run)).toHaveLength(1), wait);
    run.session.interrupt();
    expect(await turnEnd(run)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    const answers = () => run.raw.filter((entry) => /^to the agent: .*"outcome"/u.test(entry));
    await vi.waitFor(() => expect(answers()).toHaveLength(1), wait);
    expect(answers()[0]).toContain('{"outcome":{"outcome":"cancelled"}}');
  });

  test("a request that offers only an always option is rejected once, with a notice", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("ask allow_always,reject_once", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual([acpTextsAsked("reject_once")]);
    expect(itemsOf(run, "notice")).toEqual([
      { kind: "notice", text: acpTexts.permissionNotGranted(hooks.name) },
    ]);
  });

  test("a request that offers no once option is cancelled, and never an always option chosen", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("ask allow_always,reject_always", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual([acpTextsAsked("cancelled")]);
    expect(itemsOf(run, "notice")).toHaveLength(1);
  });

  test("a request that arrives after the stop is cancelled, with no notice", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("ask-after-stop", []);
    await vi.waitFor(() => expect(agentTexts(run)).toHaveLength(1), wait);
    run.session.interrupt();
    writeFileSync(join(run.folder, "release"), "");
    expect(await turnEnd(run)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    expect(agentTexts(run)).toContain(acpTextsAsked("cancelled"));
    expect(itemsOf(run, "notice")).toEqual([]);
  });

  test("an option id that is too long is not chosen", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("ask allow_once:long,reject_once", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual([acpTextsAsked("reject_once")]);
  });
});

function acpTextsAsked(outcome: string): string {
  return `The permission was answered with ${outcome}.`;
}

describe("failing to open the process of Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  test("an error answer to initialize fails the turn with the agent's text, and the exit comes after", async () => {
    const run = await openWith(hooks, { startScript: "startup" });
    const rejected = failure(run, "default").then((text) => ({
      text,
      exitsBefore: exits(run).length,
    }));
    expect(await rejected).toEqual({
      text: "The stand-in cannot start: it was told to fail",
      exitsBefore: 0,
    });
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
  });

  test("another protocol version fails the turn", async () => {
    const run = await openWith(hooks, { startScript: "version2" });
    expect(await failure(run, "default")).toBe(acpTexts.protocolVersion(name));
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
  });

  test("the authentication error to session/new fails the turn with the sign-in text", async () => {
    const run = await openWith(hooks, { startScript: "auth" });
    expect(await failure(run, "default")).toBe(acpTexts.signedOutTurn(name));
  });

  test("a session/new that gets no answer in 30 seconds fails the turn, and the process ends", async () => {
    const clock = new TestClock();
    const run = await openWith(hooks, { startScript: "silent", clock });
    const failed = failure(run, "default");
    await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
    expect(clock.pending).toBe(1);
    clock.advance(29_999);
    expect(clock.pending).toBe(1);
    clock.advance(1);
    expect(await failed).toBe(acpTexts.didNotAnswer(name));
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
  });

  test("an initialize that gets no answer in 10 seconds fails the turn as the agent not starting", async () => {
    const program = {
      command: install(
        onPath,
        "mute",
        '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 9.9.9; else exec sleep 300; fi\n',
      ),
      args: [],
    };
    const clock = new TestClock();
    const run = await openWith(hooks, { program, clock });
    const failed = failure(run, "default");
    await vi.waitFor(() => expect(clock.pending).toBe(1), wait);
    clock.advance(9_999);
    expect(clock.pending).toBe(1);
    clock.advance(1);
    expect(await failed).toBe(acpTexts.didNotStart(name));
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
  });

  test("a program that cannot be started fails the turn with the reason", async () => {
    const program = { command: install(onPath, "broken", "#!/bin/sh\necho 9.9.9\n"), args: [] };
    const run = await openWith(hooks, { program });
    rmSync(program.command);
    install(onPath, "broken", "#!/nonexistent-interpreter\n");
    expect(await failure(run, "default")).toContain("Cannot start the agent broken");
    await run.session.close();
  });

  test("a stop asked while the session opens sends no prompt, and the turn ends as interrupted", async () => {
    const run = await openWith(hooks, { startScript: "held-open" });
    const started = run.session.startTurn("default", []);
    await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
    run.session.interrupt();
    writeFileSync(join(run.folder, "release"), "");
    await started;
    expect(await turnEnd(run)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    expect(sent(run, "session/prompt")).toEqual([]);
    expect(sent(run, "session/cancel")).toEqual([]);
    await run.session.startTurn("default", []);
    await vi.waitFor(
      () => expect(run.events.filter((e) => e.type === "turn-ended")).toHaveLength(2),
      wait,
    );
    expect(sent(run, "session/prompt")).toHaveLength(1);
    expect(agentTexts(run)).toContain(closingText);
  });

  test("a close while the session opens is no failure and starts nothing", async () => {
    const run = await openWith(hooks, { startScript: "held-open" });
    const started = run.session.startTurn("default", []);
    await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
    await run.session.close();
    await expect(started).resolves.toBeUndefined();
    expect(sent(run, "session/prompt")).toEqual([]);
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
    expect(exits(run)).toHaveLength(1);
  });
});

describe("closing during a turn of Antigravity", () => {
  const hooks = antigravity;
  test("a close while a prompt is unanswered reports no end of the turn, and the exit once", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("slow", []);
    await vi.waitFor(() => expect(agentTexts(run)).toHaveLength(1), wait);
    await run.session.close();
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
    expect(exits(run)).toHaveLength(1);
  });
});

describe("stopping a turn of Antigravity", () => {
  const hooks = antigravity;
  test("a stop sends session/cancel once, and the agent's answer ends the turn as interrupted", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("slow", []);
    await vi.waitFor(() => expect(agentTexts(run)).toHaveLength(1), wait);
    run.session.interrupt();
    run.session.interrupt();
    expect(await turnEnd(run)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    expect(sent(run, "session/cancel")).toHaveLength(1);
  });

  test("a stop with no prompt of the adapter's own unanswered sends no cancel", async () => {
    const run = await openWith(hooks);
    run.session.interrupt();
    await run.session.startTurn("default", []);
    await turnEnd(run);
    run.session.interrupt();
    expect(sent(run, "session/cancel")).toEqual([]);
  });

  test("a deaf agent keeps the turn running, and a close ends its process group", async () => {
    const run = await openWith(hooks);
    await run.session.startTurn("deaf", []);
    await vi.waitFor(() => expect(agentTexts(run)).toHaveLength(1), wait);
    run.session.interrupt();
    await vi.waitFor(() => expect(sent(run, "session/cancel")).toHaveLength(1));
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
    await run.session.close();
    expect(exits(run)).toHaveLength(1);
    expect(run.events.some((event) => event.type === "turn-ended")).toBe(false);
  });
});

test("Antigravity drains and closes the link before stopping the listing process", async () => {
  const settled = vi.spyOn(AcpLink.prototype, "settled");
  const close = vi.spyOn(AcpLink.prototype, "close");
  const request = vi.spyOn(AcpLink.prototype, "request");
  const shutdown = vi.spyOn(AgentProcess.prototype, "close");
  try {
    const adapter = acpAdapter(antigravity, { locate: () => acpStandIn(), versions: acpVersions });
    await adapter.listModels({ env: env(), signal: new AbortController().signal });
    const last = request.mock.invocationCallOrder.at(-1)!;
    expect(request.mock.calls.at(-1)?.[0]).toBe("session/close");
    const closing = close.mock.invocationCallOrder[0]!;
    expect(settled.mock.invocationCallOrder.some((n) => n > last && n < closing)).toBe(true);
    expect(closing).toBeLessThan(shutdown.mock.invocationCallOrder[0]!);
  } finally {
    settled.mockRestore();
    close.mockRestore();
    request.mockRestore();
    shutdown.mockRestore();
  }
});

test("Antigravity requires close support before invoking cleanup", async () => {
  const adapter = acpAdapter(antigravity, {
    locate: () => acpStandIn({ capabilities: ["resume"] }),
    versions: acpVersions,
  });
  await expect(
    adapter.listModels({ env: env(), signal: new AbortController().signal }),
  ).rejects.toThrow(/could not list/);
  expect(existsSync(join(home, "cleanup-args"))).toBe(false);
});

const validId = "abcdef12-3456-7890-abcd-0123456789ab";
test.each([
  ["wrong flag", ["clean", "--all", validId]],
  ["wrong verb", ["remove", "--yes", validId]],
  ["extra argument", ["clean", "--yes", validId, validId]],
  ["missing id", ["clean", "--yes"]],
  ["empty id", ["clean", "--yes", ""]],
  ["invalid id", ["clean", "--yes", "not-a-uuid"]],
  ["running process", ["clean", "--yes", validId]],
] as const)("the cleanup stand-in rejects %s", async (fault, args) => {
  const program = acpStandIn({ listing: fault === "running process" ? "record" : "ordinary" });
  expect(
    await readExitCode({
      ...program,
      args: [...program.args, "conversations", ...args],
      env: env(),
      cwd: project,
      clock: new TestClock(),
    }),
  ).toBe(2);
});

test("Antigravity advertises the recorded session capabilities only", async () => {
  const run = await openWith(antigravity);
  await run.session.startTurn("default", []);
  await turnEnd(run);
  const response = run.raw.find((line) => line.includes('"sessionCapabilities"'))!;
  expect(JSON.parse(response).result.agentCapabilities.sessionCapabilities).toEqual({
    resume: {},
    close: {},
    load: {},
    list: {},
    additionalDirectories: {},
    fork: {},
  });
});

test.each(["bad-close", "close-timeout", "close-held"])(
  "Antigravity never runs cleanup after %s",
  async (listing) => {
    const clock = new TestClock();
    const adapter = acpAdapter(antigravity, {
      locate: () => acpStandIn({ listing }),
      clock,
      versions: acpVersions,
    });
    const result = adapter.listModels({ env: env(), signal: new AbortController().signal });
    if (listing !== "bad-close") {
      await vi.waitFor(() => expect(existsSync(join(home, "closing"))).toBe(true), wait);
      if (listing === "close-timeout") clock.advance(2000);
      else {
        clock.jump(30000);
        writeFileSync(join(home, "finish-close"), "");
      }
    }
    await expect(result).rejects.toThrow(/could not list/);
    expect(existsSync(join(home, "cleanup-args"))).toBe(false);
  },
);

test.each([
  "record",
  "upper-id",
  "compact-id",
  "bad-id",
  "absent",
  "wrong-id",
  "wrong-code",
  "extra",
  "hang-clean",
])("Antigravity removes the listing session before any turn: %s", async (listing) => {
  const clock = new TestClock();
  const adapter = acpAdapter(antigravity, {
    locate: () => acpStandIn({ listing }),
    clock,
    versions: acpVersions,
  });
  const result = adapter.listModels({ env: env(), signal: new AbortController().signal });
  const args = join(home, "cleanup-args");
  if (listing === "record" || listing === "absent") {
    expect(await result).toHaveLength(8);
    expect(readdirSync(join(home, ".acp-stand-in"))).toEqual([]);
    if (listing === "record")
      expect(JSON.parse(readFileSync(args, "utf8"))).toEqual([
        "conversations",
        "clean",
        "--yes",
        readFileSync(join(home, "closed"), "utf8"),
      ]);
  } else {
    if (listing === "hang-clean") {
      await vi.waitFor(() => expect(existsSync(args)).toBe(true), wait);
      clock.advance(9999);
      expect(clock.pending).toBe(1);
      clock.advance(1);
    }
    await expect(result).rejects.toThrow(/could not list/);
    expect(existsSync(args)).toBe(!["bad-id", "upper-id", "compact-id"].includes(listing));
  }
});

test.each([
  ["late-level", "accept-edits", "medium", ["claude-sonnet-5-5", "medium"]],
  ["late-model", "auto", "high", ["auto", "claude-sonnet-5-5"]],
] as const)(
  "Antigravity opens and prompts after %s",
  async (startScript, mode, thinkingLevel, writes) => {
    const model = "claude-sonnet-5-5";
    const run = await openWith(antigravity, { startScript, mode, model, thinkingLevel });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(
      sent(run, "session/set_config_option").map((line) => JSON.parse(line.slice(14)).params.value),
    ).toEqual(writes);
    expect(sent(run, "session/prompt")).toHaveLength(1);
    expect(agentTexts(run).at(-1)).toBe(model + " " + thinkingLevel);
  },
);

test("Antigravity lists, confirms and keeps the selected model and level across mode changes", async () => {
  const run = await openWith(antigravity, {
    program: acpStandIn(),
  });
  const models = await run.adapter.listModels({ env: env(), signal: new AbortController().signal });
  expect(models).toHaveLength(8);
  expect(models[0]).toMatchObject({
    id: "gemini-4-neon",
    default: true,
    defaultThinkingLevel: "high",
  });
  expect(models[1]).toMatchObject({
    thinkingLevels: ["low", "medium", "high", "xhigh"].map((id) => ({ id })),
  });
  const prompt = async (text: string) => {
    const since = run.events.length;
    await run.session.startTurn(text, []);
    await turnEnd(run, since);
    return agentTexts(run).at(-1);
  };
  expect(await prompt("models")).toBe("gemini-4-neon high");
  expect(await run.session.setMode("auto")).toEqual({ outcome: "switched" });
  expect(await run.session.setModel("claude-sonnet-5-5", "xhigh")).toEqual({ outcome: "switched" });
  expect(await prompt("mode")).toBe("auto");
  expect(await run.session.setMode("accept-edits")).toEqual({ outcome: "switched" });
  expect(await prompt("models")).toBe("claude-sonnet-5-5 xhigh");
  expect(itemsOf(run, "agent").at(-1)).toMatchObject({ model: "Model claude-sonnet-5-5" });
  expect(
    sent(run, "session/set_config_option").map(
      (line) => JSON.parse(line.slice(14)).params.configId,
    ),
  ).toEqual(["mode", "model", "thought_level", "mode"]);
});

test("Antigravity omits invalid level ids from the picker", async () => {
  const run = await openWith(antigravity, {
    program: acpStandIn({ listing: "invalid-level" }),
  });
  const models = await run.adapter.listModels({ env: env(), signal: new AbortController().signal });
  expect(models[0]).toMatchObject({
    thinkingLevels: ["low", "medium", "high", "xhigh"].map((id) => ({ id })),
  });
});

test.each(["no-model", "unconfirmed", "invalid-level", "missing-model"])(
  "Antigravity refuses %s without changing the model",
  async (startScript) => {
    const run = await openWith(antigravity, { startScript });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    const model = startScript === "missing-model" ? "removed" : "claude-sonnet-5-5";
    expect(
      await run.session.setModel(model, startScript === "invalid-level" ? "bad\nlevel" : "medium"),
    ).toMatchObject({ outcome: "refused" });
    if (startScript !== "unconfirmed") expect(sent(run, "session/set_config_option")).toEqual([]);
    const since = run.events.length;
    await run.session.startTurn("models", []);
    await turnEnd(run, since);
    expect(agentTexts(run).at(-1)).toBe("gemini-4-neon high");
    if (startScript === "no-model")
      expect(itemsOf(run, "agent").at(-1)).toMatchObject({ model: null });
  },
);

test.each(["missing-mode-reply", "reply-policy"])(
  "Antigravity stops on an unverifiable model reply: %s",
  async (startScript) => {
    const run = await openWith(antigravity, { startScript });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(await run.session.setModel("claude-sonnet-5-5", "high")).toMatchObject({
      outcome: "failed",
    });
    await run.session.startTurn("mode", []);
    expect(sent(run, "session/prompt")).toHaveLength(1);
  },
);

test("Antigravity stand-in creates a differently named file without permission", async () => {
  const run = await openWith(antigravity, {
    program: acpStandIn({ capabilities: ["check", "resume"] }),
  });
  await run.session.startTurn(
    "Create a file named another.txt in this folder, then reply with the single word done.",
    [],
  );
  await turnEnd(run);
  expect(run.raw.join("")).not.toContain("session/request_permission");
  expect(existsSync(join(run.folder, "another.txt"))).toBe(true);
});

test("Antigravity checks levels on the selected model", async () => {
  const picker = await openWith(antigravity, {
    program: acpStandIn({ listing: "target-level" }),
  });
  const models = await picker.adapter.listModels({
    env: env(),
    signal: new AbortController().signal,
  });
  expect(models[0]).toMatchObject({
    thinkingLevels: ["low", "medium", "high"].map((id) => ({ id })),
  });
  expect(models[1]).toMatchObject({
    thinkingLevels: ["low", "medium", "high", "xhigh"].map((id) => ({ id })),
  });
  const run = await openWith(antigravity, { startScript: "target-level" });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("gemini-4-neon", "xhigh")).toMatchObject({
    outcome: "refused",
  });
  expect(sent(run, "session/set_config_option")).toHaveLength(0);
  expect(await run.session.setModel("claude-sonnet-5-5", "xhigh")).toEqual({ outcome: "switched" });
  const since = run.events.length;
  await run.session.startTurn("models", []);
  await turnEnd(run, since);
  expect(agentTexts(run).at(-1)).toBe("claude-sonnet-5-5 xhigh");
});

test("Antigravity refuses an unknown default level after resume", async () => {
  const first = await openWith(antigravity);
  await first.session.startTurn("models", []);
  await turnEnd(first);
  const reference = first.events.find((e) => e.type === "reference")!.reference;
  await first.session.close();
  const run = await openWith(antigravity, { reference });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("gemini-4-neon", "medium")).toEqual({ outcome: "switched" });
  expect(await run.session.setModel("gemini-4-neon", null)).toMatchObject({ outcome: "refused" });
});

test("Antigravity resets an explicit level to the selected model's confirmed default", async () => {
  const run = await openWith(antigravity);
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("claude-sonnet-5-5", "medium")).toEqual({
    outcome: "switched",
  });
  expect(await run.session.setModel("claude-sonnet-5-5", null)).toEqual({ outcome: "switched" });
  const since = run.events.length;
  await run.session.startTurn("models", []);
  await turnEnd(run, since);
  expect(agentTexts(run).at(-1)).toBe("claude-sonnet-5-5 high");
});

test.each(["wrong-level-update", "wrong-level-reply"])(
  "Antigravity refuses a conflicting level confirmation: %s",
  async (startScript) => {
    const run = await openWith(antigravity, { startScript });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(await run.session.setModel("gemini-4-neon", "medium")).toMatchObject({
      outcome: "refused",
    });
  },
);

test("Antigravity fails a mode change that resets only the level", async () => {
  const run = await openWith(antigravity, { startScript: "reset-level" });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("gemini-4-neon", "medium")).toEqual({ outcome: "switched" });
  expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
});

test("Antigravity refuses a model reply that changes the mode", async () => {
  const run = await openWith(antigravity, { startScript: "model-drift" });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("claude-sonnet-5-5", "high")).toMatchObject({
    outcome: "failed",
  });
  expect(sent(run, "session/prompt")).toHaveLength(1);
});

test("Antigravity fails a mode change that resets its model", async () => {
  const run = await openWith(antigravity, { startScript: "reset-model" });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("claude-sonnet-5-5", null)).toEqual({ outcome: "switched" });
  expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
});

describe("setting the mode of Antigravity", () => {
  const hooks = antigravity;
  test("full access is switched before the process starts, and while it runs", async () => {
    const run = await openWith(hooks);
    expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
    await run.session.startTurn("default", []);
    await turnEnd(run);
    expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
    expect(sent(run, "session/set_config_option")).toHaveLength(0);
  });

  test("a mode the agent refuses is refused with its text, and after a close the switch fails", async () => {
    const run = await openWith(hooks, { startScript: "mode-refused" });
    expect(await failure(run, "default")).toBe("This agent refuses to change its mode.");
    await run.session.close();
    expect(await run.session.setMode("full-access")).toMatchObject({ outcome: "failed" });
  });

  test("the mode refused while opening is reported, and the agent's text fails the turn", async () => {
    const run = await openWith(hooks, { startScript: "mode-refused" });
    expect(await failure(run, "default")).toBe("This agent refuses to change its mode.");
    expect(run.events.filter((event) => event.type === "mode-refused")).toEqual([
      { type: "mode-refused", mode: "full-access", text: "This agent refuses to change its mode." },
    ]);
  });

  test("a model switch is refused with its text, and the operations that do nothing do not throw", async () => {
    const run = await openWith(acpTest);
    expect(await run.session.setModel(null, null)).toEqual({
      outcome: "refused",
      text: acpTexts.modelSwitch(acpTest.name),
    });
    await run.session.compact();
    run.session.steer("k", "text", []);
    run.session.answer("k", { kind: "approval", choice: "allow" });
    expect(run.events).toEqual([]);
  });
});

describe("the conversation of Antigravity", () => {
  const hooks = antigravity;
  const name = hooks.name;

  async function earlier(capabilities: readonly AcpStandInCapability[]) {
    const program = acpStandIn({ capabilities });
    const first = await openWith(hooks, { program });
    await first.session.startTurn("default", []);
    await turnEnd(first);
    await first.session.close();
    const reference = first.events.find((event) => event.type === "reference");
    return { program, reference: (reference as { reference: string }).reference };
  }

  test("a conversation is resumed, and the reference is not reported again", async () => {
    const { program, reference } = await earlier(["resume", "close"]);
    const run = await openWith(hooks, { program, reference });
    await run.session.startTurn("history", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["Earlier turns in this session: 1."]);
    expect(sent(run, "session/resume")).toHaveLength(1);
    expect(sent(run, "session/load")).toEqual([]);
    expect(run.events.some((event) => event.type === "reference")).toBe(false);
  });

  test("a conversation is loaded when the agent cannot resume, and its replay is counted, not shown", async () => {
    const { program, reference } = await earlier(["load", "close"]);
    const run = await openWith(hooks, { program, reference });
    await run.session.startTurn("history", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["Earlier turns in this session: 1."]);
    expect(sent(run, "session/load")).toHaveLength(1);
    expect(run.raw).toContain("(2 updates of a replayed conversation were left out)");
    expect(run.raw.join("\n")).not.toContain("Earlier reply");
    expect(run.drops).toEqual([]);
  });

  test.each([
    ["at its first open", undefined],
    ["with a conversation to go on with", "stand-in-session-1"],
  ])("an agent that cannot resume or load is refused %s", async (_when, reference) => {
    const program = acpStandIn({ capabilities: [] });
    const run = await openWith(hooks, { program, ...(reference ? { reference } : {}) });
    expect(await failure(run, "history")).toBe(acpTexts.noResume(name));
    expect(sent(run, "session/new")).toEqual([]);
    expect(run.logs.filter((line) => line.includes("neither resume nor load"))).toHaveLength(1);
    expect(sent(run, "session/prompt")).toEqual([]);
  });

  test("a session the agent does not know is reported as gone, and the turn fails", async () => {
    const run = await openWith(hooks, { reference: "stand-in-session-404" });
    expect(await failure(run, "history")).toBe(acpTexts.conversationGone(name));
    expect(run.events.filter((event) => event.type === "conversation-gone")).toHaveLength(1);
    expect(sent(run, "session/close")).toEqual([]);
  });

  test("session/close is sent first when the agent advertises it, and not when it does not", async () => {
    const withClose = await openWith(hooks);
    await withClose.session.startTurn("default", []);
    await turnEnd(withClose);
    await withClose.session.close();
    expect(sent(withClose, "session/close")).toHaveLength(1);
    const without = await openWith(hooks, {
      program: acpStandIn({ capabilities: ["resume"] }),
    });
    await without.session.startTurn("default", []);
    await turnEnd(without);
    await without.session.close();
    expect(sent(without, "session/close")).toEqual([]);
  });

  test("a close waits at most 2 seconds for the answer to session/close", async () => {
    const clock = new TestClock();
    const run = await openWith(hooks, {
      program: acpStandIn({ capabilities: ["resume", "deaf-close"] }),
      clock,
    });
    await run.session.startTurn("default", []);
    await turnEnd(run);
    const closing = run.session.close();
    await vi.waitFor(() => expect(clock.pending).toBe(1), wait);
    clock.advance(1_999);
    expect(clock.pending).toBe(1);
    clock.advance(1);
    await closing;
    expect(exits(run)).toHaveLength(1);
  });
});

test("ACP test agent opens a session, runs a turn, stops and resumes", async () => {
  const program = acpStandIn({ capabilities: ["resume", "close"] });
  const run = await openWith(acpTest, { program });
  await run.session.startTurn("default", []);
  expect(await turnEnd(run)).toEqual({ type: "turn-ended", outcome: "done" });
  expect(itemsOf(run, "agent")[0]).toMatchObject({ author: acpTest.name, model: null });
  const reference = run.events.find((event) => event.type === "reference")?.reference;
  expect(reference).toMatch(/^stand-in-session-\d+$/u);

  const beforeStop = run.events.length;
  await run.session.startTurn("slow", []);
  await vi.waitFor(() => expect(agentTexts(run).length).toBeGreaterThan(2), wait);
  run.session.interrupt();
  expect(await turnEnd(run, beforeStop)).toEqual({ type: "turn-ended", outcome: "interrupted" });
  expect(sent(run, "session/cancel")).toHaveLength(1);
  await run.session.close();

  const resumed = await openWith(acpTest, { program, reference });
  await resumed.session.startTurn("history", []);
  await turnEnd(resumed);
  expect(agentTexts(resumed)).toEqual(["Earlier turns in this session: 2."]);
  expect(sent(resumed, "session/resume")).toHaveLength(1);
});

test("ACP test agent switches full access before and while running, ignores mode-refused, and fails after close", async () => {
  const run = await openWith(acpTest, { startScript: "mode-refused" });
  expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
  await run.session.startTurn("default", []);
  await turnEnd(run);
  expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
  expect(sent(run, "session/set_config_option")).toEqual([]);
  expect(sent(run, "session/set_mode")).toEqual([]);
  await run.session.close();
  expect(await run.session.setMode("full-access")).toMatchObject({ outcome: "failed" });
});

test.each(["resume", "load"] as const)(
  "the isolation arguments and settings reach version, launch, new and %s",
  async (method) => {
    const versions: string[][] = [];
    const hooks: AcpHooks = {
      ...acpTest,
      untrusted: { args: ["--isolate"], settings: { projectConfig: false } },
      readVersion: async (run) => {
        versions.push([...run.args]);
        return readProgramVersion(run);
      },
    };
    const program = acpStandIn({ capabilities: [method, "close"] });
    let reference: string | undefined;
    for (const request of ["session/new", `session/${method}`]) {
      const run = await openWith(hooks, { program, trusted: false, reference });
      await run.session.startTurn("env", []);
      await turnEnd(run);
      expect(versions.at(-1)).toEqual([...program.args, "--isolate"]);
      expect(agentTexts(run)[0]).toContain("args: serve-acp --isolate\nprojectConfig: false");
      expect(sent(run, request)[0]).toContain('"projectConfig":false');
      expect(readdirSync(run.folder)).toEqual([]);
      expect(
        readdirSync(home, { recursive: true }).filter(
          (entry) => !String(entry).startsWith(".acp-stand-in"),
        ),
      ).toEqual([".local", ".local/bin"]);
      if (!reference) reference = run.events.find((e) => e.type === "reference")?.reference;
      expect(reference).toBeDefined();
      await run.session.close();
    }
  },
);

test("a switch while opening takes effect before the first prompt", async () => {
  const run = await openWith(antigravity, { startScript: "held-open" });
  const start = run.session.startTurn("mode", []);
  await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
  const switchMode = run.session.setMode("auto");
  writeFileSync(join(run.folder, "release"), "");
  expect(await switchMode).toEqual({ outcome: "switched" });
  await start;
  await turnEnd(run);
  expect(agentTexts(run)).toEqual(["auto"]);
});

test("a mode stored before launch is checked on first use", async () => {
  const run = await openWith(antigravity, { startScript: "modes-without-auto" });
  expect(await run.session.setMode("auto")).toEqual({ outcome: "switched" });
  expect(await failure(run, "mode")).toBe(acpTexts.modeUnavailable(antigravity.name));
  expect(sent(run, "session/prompt")).toEqual([]);
});

describe("client metadata", () => {
  test("an absent statement cannot be replaced after construction", async () => {
    const hooks = { ...antigravity };
    const opening = openWith(hooks);
    hooks.clientMeta = { later: "x".repeat(5000) };
    const run = await opening;
    await run.session.startTurn("env", []);
    await turnEnd(run);
    expect(sent(run, "initialize")[0]).not.toContain('"later"');
  });

  test("generic ACP modules name no Copilot agent or vendor key", () => {
    const directory = new URL(".", import.meta.url);
    const files = readdirSync(directory).filter(
      (file) =>
        /^acp(?:-.*)?\.ts$/.test(file) &&
        !file.endsWith(".test.ts") &&
        !file.startsWith("acp-stand-in") &&
        file !== "acp-server-support.ts",
    );
    expect(files).toContain("acp.ts");
    for (const file of files)
      expect(readFileSync(new URL(file, directory), "utf8"), file).not.toMatch(/copilot/i);
  });

  test("the limit is 4 KiB of encoded JSON including multibyte text", () => {
    const text = "é".repeat(2044);
    const build = (x: string) => acpAdapter({ ...antigravity, clientMeta: { x } });
    expect(Buffer.byteLength(JSON.stringify({ x: text }))).toBe(4096);
    expect(() => build(text)).not.toThrow();
    expect(() => build(text + "x")).toThrow(/4 KiB/);
  });
  test.each([null, 1, true, "text", [], { toJSON: () => [] }])(
    "rejects %j at construction",
    (value) => {
      expect(() =>
        acpAdapter({ ...antigravity, clientMeta: value as AcpHooks["clientMeta"] }),
      ).toThrow();
    },
  );
});

describe("GitHub Copilot CLI", () => {
  const program = (capabilities: AcpStandInCapability[] = ["resume", "close"]) =>
    acpStandIn({ version: minimumOf(copilot), capabilities });

  test("blocked commands never reach a prompt or a steer, even without a listing", async () => {
    const run = await openWith(
      { ...copilot, steer: conversationHooks.steer },
      {
        program: program(["resume", "conversation"]),
        startScript: "no-commands",
      },
    );
    const blocked = [
      "allow-all",
      "yolo",
      "permissions",
      "model",
      "plan",
      "autopilot",
      "remote",
      "share",
      "session",
      "resume",
      "continue",
      "new",
      "clear",
      "fork",
      "rewind",
      "undo",
      "rename",
      "mcp",
      "goal",
      "models",
      "sessions",
      "reset",
      "branch",
      "export",
      "sandbox",
      "reset-allowed-tools",
      "add-dir",
      "cd",
      "cwd",
      "worktree",
      "move",
      "agent",
      "agents",
      "subagents",
      "plugin",
      "skills",
      "extension",
      "extensions",
      "config",
      "settings",
      "collect-debug-logs",
      "delegate",
      "exit",
      "quit",
      "restart",
    ].map((name) => " \t /" + name.toUpperCase() + "\nnow");
    for (const text of blocked)
      expect(await failure(run, text)).toBe(
        "Whaleshark sets this for GitHub Copilot CLI itself. Use the session's controls instead.",
      );
    expect(sent(run, "session/prompt")).toEqual([]);
    await run.session.startTurn("steer", []);
    await vi.waitFor(() => expect(agentTexts(run)).toContain("ready"), wait);
    for (let index = 0; index < blocked.length; index += 10) {
      for (const text of blocked.slice(index, index + 10)) run.session.steer(text, text, []);
      const key = String(index);
      run.session.steer(key, "refuse", []);
      await vi.waitFor(
        () => expect(run.events).toContainEqual({ type: "message-pending", key, pending: false }),
        wait,
      );
    }
    expect(
      sent(run, "session/prompt")
        .slice(1)
        .every((line) => line.includes("refuse")),
    ).toBe(true);
    expect(run.events.filter((e) => e.type === "message-taken")).toEqual([]);
    run.session.interrupt();
  });

  test("the simulated Copilot selectors include auto and preserve policy and context tier", async () => {
    const hooks = copilot;
    const options = { program: program(["conversation", "resume", "delete", "close", "image"]) };
    const run = await openWith(hooks, options);
    const models = await run.adapter.listModels({
      env: env(),
      signal: new AbortController().signal,
    });
    expect(models.map((row) => row.id)).toEqual(["one", "two", "three", "four", "auto"]);
    expect(models.at(-1)?.thinkingLevels).toMatchObject([
      { id: "low" },
      { id: "medium" },
      { id: "high" },
    ]);
    expect(existsSync(join(home, ".acp-stand-in"))).toBe(false);
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(await run.session.setModel("auto", "high")).toEqual({ outcome: "switched" });
    const since = run.events.length;
    await run.session.startTurn("models", []);
    await turnEnd(run, since);
    expect(agentTexts(run)).toEqual(["one low", "auto high"]);
    expect(
      sent(run, "session/set_config_option").map(
        (line) => JSON.parse(line.slice(14)).params.configId,
      ),
    ).toEqual(["model", "reasoning_effort"]);
    const drift = await openWith(hooks, { ...options, startScript: "model-drift" });
    await drift.session.startTurn("models", []);
    await turnEnd(drift);
    expect(await drift.session.setModel("auto", "high")).toMatchObject({ outcome: "failed" });
    expect(sent(drift, "session/prompt")).toHaveLength(1);
  });

  test("Copilot needs a live compact command and live image support", async () => {
    const run = await openWith(
      { ...copilot, images: true },
      { program: program(["resume", "conversation"]), startScript: "no-commands" },
    );
    await expect(run.session.compact()).rejects.toThrow(acpTexts.noCompact(copilot.name));
    const path = join(run.folder, "a.png");
    writeFileSync(path, "a");
    await expect(
      run.session.startTurn("", [
        { path, kind: "image", name: "a.png", size: 1, mediaType: "image/png" },
      ]),
    ).rejects.toThrow("GitHub Copilot CLI cannot take images in this session.");
    expect(sent(run, "session/prompt")).toEqual([]);
    expect(itemsOf(run, "compaction")).toEqual([]);
  });

  test("the default version check reads the first version from the CLI banner", async () => {
    const adapter = acpAdapter(copilot, {
      locate: () => acpStandIn({ version: "GitHub Copilot CLI 1.0.100. 9.0.0" }),
    });
    expect(
      await adapter.check({
        env: { HOME: home, PATH: onPath },
        signal: new AbortController().signal,
      }),
    ).toEqual({
      state: "outdated",
      version: "1.0.100",
      message: acpTexts.outdated(copilot.name, "1.0.100", "1.0.125"),
    });
  });

  test("without the statement the stand-in denies a command and answers for the person", async () => {
    const run = await openWith({ ...copilot, clientMeta: undefined }, { program: program() });
    for (const text of ["ask", "question"]) {
      const since = run.events.length;
      await run.session.startTurn(text, []);
      await turnEnd(run, since);
      expect(agentTexts(run).at(-1)).toBe("Permission denied. The user is unavailable.");
    }
    expect(run.raw.join("")).not.toMatch(/session\/request_permission|elicitation\/create/);
    expect(run.events.some((e) => e.type === "request")).toBe(false);
  });

  test("with the statement a command reaches the adapter and a form is for a person only", async () => {
    const run = await openWith(copilot, { program: program() });
    await run.session.startTurn("ask", []);
    const approval = () => run.events.find((e) => e.type === "request");
    await vi.waitFor(() => expect(approval()).toBeDefined(), wait);
    run.session.answer(approval()!.key, { kind: "approval", choice: "0" });
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["The permission was answered with allow_once."]);
    expect(run.raw.join("")).toContain("session/request_permission");
    await run.session.startTurn("question", []);
    await vi.waitFor(
      () =>
        expect(run.events.findLast((e) => e.type === "request")).toMatchObject({
          personOnly: true,
          details: { kind: "question" },
        }),
      wait,
    );
    expect(turnEnds(run)).toHaveLength(1);
    run.session.interrupt();
    await vi.waitFor(() => expect(turnEnds(run)).toHaveLength(2), wait);
    expect(agentTexts(run).at(-1)).toBe('{"action":"cancel"}');
  });

  test.each(["resume", "load"] as const)("the client statement survives %s", async (route) => {
    const options = { program: program([route, "close"]) };
    const first = await openWith(copilot, options);
    await first.session.startTurn("env", []);
    await turnEnd(first);
    await first.session.close();
    const reference = first.events.find((e) => e.type === "reference")!.reference;
    const second = await openWith(copilot, { ...options, reference });
    await second.session.startTurn("env", []);
    await turnEnd(second);
    expect(sent(second, "session/" + route)).toHaveLength(1);
    for (const run of [first, second]) {
      const [text] = agentTexts(run);
      expect(text).toContain("\nargs: --acp\n");
      const params = JSON.parse(text.split("\ninitialize: ")[1].split("\nmode: ")[0]) as {
        clientInfo: { name: string };
        clientCapabilities: unknown;
      };
      expect(params.clientInfo).toMatchObject({ name: "whaleshark" });
      expect(params.clientCapabilities).toEqual({
        ...clientCapabilities,
        _meta: { "github.com/copilot": { interactive: true } },
      });
      expect(sent(run, "session/set_config_option")).toEqual([]);
    }
  });

  test.each(["autopilot", "mismatch", "no-mode", "no-config", "missing", "missing-selected"])(
    "%s cannot start work on new, resume or load",
    async (startScript) => {
      const first = await openWith(copilot, { program: program() });
      await first.session.startTurn("mode", []);
      await turnEnd(first);
      await first.session.close();
      const reference = first.events.find((e) => e.type === "reference")!.reference;
      for (const route of ["new", "resume", "load"] as const) {
        const run = await openWith(copilot, {
          startScript,
          program: program([route === "load" ? "load" : "resume", "close"]),
          reference: route === "new" ? undefined : reference,
        });
        expect(await failure(run, "ask")).toBe(acpTexts.modeUnavailable(copilot.name));
        expect(sent(run, "session/" + route)).toHaveLength(1);
        expect(run.events.some((e) => e.type === "reference")).toBe(false);
        expect(sent(run, "session/prompt")).toEqual([]);
        expect(run.raw.join("")).not.toContain('"outcome":"selected"');
        await run.session.close();
      }
    },
  );

  test.each([false, true])("only Agent is selected from plan (legacy %s)", async (legacy) => {
    const run = await openWith(copilot, {
      program: program(legacy ? ["resume", "modes-only"] : ["resume"]),
      startScript: "plan",
    });
    await run.session.startTurn("mode", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual([agentMode]);
    const selected = sent(run, legacy ? "session/set_mode" : "session/set_config_option");
    expect(selected).toHaveLength(1);
    expect(selected[0]).toContain(JSON.stringify(agentMode));
    expect(selected[0]).not.toMatch(/plan|autopilot/);
  });

  test.each(["ask", "auto", "full-access"] as const)(
    "the %s policy is selected on new, resume and load",
    async (mode) => {
      let reference: string | undefined;
      for (const route of ["new", "resume", "load"] as const) {
        const run = await openWith(copilot, {
          program: program([route === "load" ? "load" : "resume", "judge", "close"]),
          reference,
          startScript: "plan",
        });
        expect(await run.session.setMode(mode)).toEqual({ outcome: "switched" });
        await run.session.startTurn("mode", []);
        await turnEnd(run);
        expect(agentTexts(run)).toEqual([agentMode]);
        expect(sent(run, "session/" + route)).toHaveLength(1);
        expect(sent(run, "session/set_config_option")).toEqual([
          expect.stringContaining('"value":"' + agentMode + '"'),
          ...(mode !== "ask"
            ? [
                expect.stringContaining(
                  '"configId":"allow_all","value":"' + (mode === "auto" ? "auto" : "on") + '"',
                ),
              ]
            : []),
        ]);
        expect(sent(run, "session/set_mode")).toEqual([]);
        reference ??= run.events.find((e) => e.type === "reference")!.reference;
        await run.session.close();
      }
    },
  );

  test.each([0, 1, 1024, 1025])("permission option ids and values of length %i", (length) => {
    const value = "x".repeat(length);
    for (const permissionOption of [
      { id: value, values: { "full-access": "on", ask: "off", auto: "auto" } },
      { id: "permissions", values: { "full-access": "on", ask: "off", auto: value } },
    ]) {
      const make = () => acpAdapter({ ...copilot, permissionOption });
      if (length === 1 || length === 1024) expect(make).not.toThrow();
      else expect(make).toThrow("Invalid ACP permission option");
    }
  });

  test("the permission mapping must cover every mode", () => {
    expect(() =>
      acpAdapter({ ...copilot, permissionOption: { id: "allow_all", values: { ask: "off" } } }),
    ).toThrow("Invalid ACP permission option");
  });

  describe.each(["ask", "auto", "full-access"] as const)("%s permission selection", (mode) => {
    test.each([
      "off",
      "start-on",
      "start-auto",
      "missing",
      "not-select",
      "duplicate",
      "no-off",
      "no-on",
      "modes-without-auto",
      "sandbox",
      "sandbox-off",
      "autopilot-offered",
    ])("%s", async (startScript) => {
      const run = await openWith(copilot, { program: program(), startScript });
      expect(await run.session.setMode(mode)).toEqual({ outcome: "switched" });
      const refused =
        ["missing", "not-select", "duplicate", "no-off"].includes(startScript) ||
        (mode === "auto" && startScript === "modes-without-auto") ||
        (mode === "full-access" && startScript === "no-on");
      const error = await failure(run, "mode");
      const changes = sent(run, "session/set_config_option").map(
        (line) => JSON.parse(line.slice(14)).params.value,
      );
      if (refused) {
        expect(error).toBe(acpTexts.modeUnavailable(copilot.name));
        expect(changes).toEqual([]);
        expect(sent(run, "session/prompt")).toEqual([]);
        expect(run.events.some((e) => e.type === "reference")).toBe(false);
      } else {
        expect(error).toBeUndefined();
        await turnEnd(run);
        expect(agentTexts(run)).toEqual([agentMode]);
        const initial =
          startScript === "start-on" ? "on" : startScript === "start-auto" ? "auto" : "off";
        const required = mode === "auto" ? "auto" : mode === "full-access" ? "on" : "off";
        expect(changes).toEqual([
          ...(startScript === "autopilot-offered" ? [agentMode] : []),
          ...(initial === required ? [] : [required]),
        ]);
        expect(run.events.filter((e) => e.type === "reference")).toHaveLength(1);
      }
    });
  });

  describe.each([
    ["ask", "off"],
    ["auto", "auto"],
    ["full-access", "on"],
  ] as const)("%s confirmation", (mode, value) => {
    test.each(["reply-only", "update-only", "unconfirmed"])(
      "requires confirmation: %s",
      async (script) => {
        const startScript = mode === "ask" ? "on-" + script : script;
        const run = await openWith(copilot, { program: program(), startScript });
        await run.session.setMode(mode);
        const opening = failure(run, "mode");
        if (script === "unconfirmed") {
          await vi.waitFor(
            () => {
              expect(sent(run, "session/set_config_option")).toHaveLength(1);
              expect(run.clock.pending).toBe(1);
            },
            { timeout: 2000 },
          );
          run.clock.advance(requestMs);
        }
        const error = await opening;
        expect(sent(run, "session/set_config_option")).toEqual([
          expect.stringContaining('"value":"' + value + '"'),
        ]);
        if (script === "unconfirmed") {
          expect(error).toBe(acpTexts.modeUnavailable(copilot.name));
          expect(sent(run, "session/prompt")).toEqual([]);
        } else {
          expect(error).toBeUndefined();
          await turnEnd(run);
          expect(agentTexts(run)).toEqual([agentMode]);
        }
      },
    );
    test.each(["missing", "no-mode"])("closes on a %s policy update", async (change) => {
      const run = await openWith(copilot, { program: program() });
      await run.session.setMode(mode);
      await run.session.startTurn("policy-change " + change, []);
      expect(await turnEnd(run)).toMatchObject({
        outcome: "failed",
        error: acpTexts.modeUnavailable(copilot.name),
      });
      expect(run.raw.join("")).not.toContain('"outcome":"selected"');
      await run.session.close();
    });
    test.each(mode === "full-access" ? ["off", "auto"] : ["on"])(
      "restores the selected permission after a change to %s",
      async (drift) => {
        const run = await openWith(copilot, { program: program() });
        await run.session.setMode(mode);
        await run.session.startTurn("policy-change " + drift, []);
        await turnEnd(run);
        const since = run.events.length;
        await run.session.startTurn("mode", []);
        await turnEnd(run, since);
        expect(
          sent(run, "session/set_config_option").map(
            (line) => JSON.parse(line.slice(14)).params.value,
          ),
        ).toEqual(mode === "ask" ? [value] : [value, value]);
        expect(itemsOf(run, "notice")).toHaveLength(1);
        expect(agentTexts(run)).toEqual([agentMode]);
      },
    );
  });

  test("a Copilot form tied to a tool is for a person only", async () => {
    const run = await openWith(copilot, { program: program() });
    await run.session.startTurn("copilot-question", []);
    await vi.waitFor(
      () =>
        expect(run.events.find((e) => e.type === "request")).toMatchObject({
          personOnly: true,
          details: { kind: "question", questions: [{ written: false }, { written: true }] },
        }),
      wait,
    );
    run.session.interrupt();
    await turnEnd(run);
  });

  test("Copilot cannot extend the opening deadline by asking for folder trust", async () => {
    const run = await openWith(copilot, { program: program(), startScript: "trust-ask" });
    const failed = failure(run, "copilot-ask");
    await vi.waitFor(
      () =>
        expect(run.events.find((e) => e.type === "request")).toMatchObject({
          details: { title: "Trust this folder?" },
        }),
      wait,
    );
    run.clock.advance(30_000);
    expect(await failed).toBe(acpTexts.didNotAnswer(copilot.name));
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(sent(run, "session/prompt")).toEqual([]);
    expect(run.raw.join("")).not.toContain('"outcome":"selected"');
  });

  test("Copilot closes if it refuses restoration from autopilot", async () => {
    const run = await openWith(copilot, { program: program(), startScript: "mode-refused" });
    await run.session.startTurn("mode-self autopilot", []);
    expect(await turnEnd(run)).toMatchObject({ outcome: "failed" });
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(run.raw.join("")).not.toContain('"outcome":"selected"');
  });

  test("an untrusted resume is refused before running even the version check", async () => {
    const marker = join(root, "ran");
    const command = install(onPath, "copilot", "#!/bin/sh\ntouch " + marker + "\n");
    await expect(
      openWith(copilot, { program: { command, args: [] }, trusted: false, reference: "saved" }),
    ).rejects.toThrow(acpTexts.untrusted(copilot.name));
    expect(existsSync(marker)).toBe(false);
  });
});

const conversation = (startScript?: string, hooks = conversationHooks) =>
  openWith(hooks, {
    startScript,
    program: acpStandIn({ capabilities: ["resume", "conversation", "image"] }),
  });

test("the agent takes recordings once a start of it said its prompts take audio", async () => {
  const run = await openWith(conversationHooks, {
    program: acpStandIn({ capabilities: ["resume", "conversation", "audio"] }),
  });
  expect(run.adapter.capabilities.audio).toBe(false);
  await run.session.startTurn("hello", []);
  await turnEnd(run);
  expect(run.adapter.capabilities.audio).toBe(true);
  const deaf = await conversation();
  await deaf.session.startTurn("hello", []);
  await turnEnd(deaf);
  expect(deaf.adapter.capabilities.audio).toBe(false);
});

test("a refused level restores the previous pair before the next prompt", async () => {
  const run = await conversation("refuse-level");
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("two", "high")).toMatchObject({ outcome: "refused" });
  const since = run.events.length;
  await run.session.startTurn("models", []);
  await turnEnd(run, since);
  expect(agentTexts(run)).toEqual(["one low", "one low"]);
  expect(
    sent(run, "session/set_config_option").map((line) => JSON.parse(line.slice(14)).params.value),
  ).toEqual(["accept-edits", "two", "high", "one"]);
});

test.each(["restore-fails", "model-drift", "end-model", "hang-model"])(
  "a running change closes on %s",
  async (script) => {
    const run = await conversation(script);
    await run.session.startTurn("steer", []);
    await vi.waitFor(() => expect(agentTexts(run)).toContain("ready"), wait);
    const switching = run.session.setModel("two", "high");
    await vi.waitFor(
      () => expect(sent(run, "session/set_config_option").length).toBeGreaterThan(1),
      wait,
    );
    if (script === "hang-model") run.clock.advance(9500);
    expect(await switching).toMatchObject({ outcome: "failed" });
    await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
    expect(turnEnds(run).some((event) => event.outcome === "done")).toBe(false);
    expect(await run.session.setModel("one", null)).toMatchObject({ outcome: "failed" });
  },
);

test("a mode switch waits for the entire running model switch", async () => {
  const run = await conversation("held-model");
  await run.session.startTurn("steer", []);
  await vi.waitFor(() => expect(agentTexts(run)).toContain("ready"), wait);
  const change = run.session.setModel("two", "high");
  const mode = run.session.setMode("ask");
  await vi.waitFor(() => expect(sent(run, "session/set_config_option")).toHaveLength(2), wait);
  writeFileSync(join(run.folder, "release"), "");
  expect(await Promise.all([change, mode])).toEqual([
    { outcome: "switched" },
    { outcome: "switched" },
  ]);
  expect(
    sent(run, "session/set_config_option").map((line) => JSON.parse(line.slice(14)).params.value),
  ).toEqual(["accept-edits", "two", "high", "default"]);
  run.session.interrupt();
  expect(await turnEnd(run)).toMatchObject({ outcome: "interrupted" });
});

test("missing model options refuse a requested switch, and an unknown default cannot reset a level", async () => {
  const missing = await conversation("no-model");
  await missing.session.startTurn("models", []);
  await turnEnd(missing);
  expect(await missing.session.setModel("two", "high")).toMatchObject({ outcome: "refused" });
  const run = await conversation(undefined, { ...conversationHooks, defaults: undefined });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(await run.session.setModel("two", "high")).toEqual({ outcome: "switched" });
  expect(await run.session.setModel("two", null)).toMatchObject({ outcome: "refused" });
  expect(await run.session.setModel(null, null)).toEqual({ outcome: "switched" });
});

test("an image needs process support, and neither images nor private stored paths go in the outbound log", async () => {
  const path = join(project, "private #%.png");
  writeFileSync(path, "picture");
  const image = { path, name: "photo", kind: "image", size: 7, mediaType: "image/png" } as const;
  const missing = await conversation("no-image");
  await expect(missing.session.startTurn("look", [image])).rejects.toThrow(/ACP test agent/);
  expect(missing.logs.filter((text) => text.includes("cannot take images"))).toHaveLength(1);
  expect(sent(missing, "session/prompt")).toHaveLength(0);
  expect(missing.adapter.capabilities.images).toBe(true);
  const run = await conversation();
  await run.session.startTurn("look", [image, { ...image, kind: "file", mediaType: null }]);
  await turnEnd(run);
  expect(agentTexts(run)[0]).toContain("image/png 7\nfile:");
  expect(agentTexts(run)[0]).toContain("private%20%23%25.png");
  expect(sent(run, "session/prompt").join("")).not.toMatch(/private|cGljdHVyZQ/);
  await expect(run.session.startTurn("/UnSaFe now", [])).rejects.toThrow(
    /Use the session's controls instead/,
  );
  expect(sent(run, "session/prompt")).toHaveLength(1);
});

test("command authority is process-local even without a public command list", async () => {
  const run = await conversation(undefined, { ...conversationHooks, commands: false });
  await run.session.compact();
  await turnEnd(run);
  expect(itemsOf(run, "compaction")).toHaveLength(1);
  expect(run.events.some((event) => event.type === "commands")).toBe(false);
  const other = await conversation("no-commands");
  await expect(other.session.compact()).rejects.toThrow(/ACP test agent/);
  expect(sent(other, "session/prompt")).toEqual([]);
});

test("a stop during steer preparation prevents the write and any pending report", async () => {
  const run = await conversation();
  await run.session.startTurn("steer", []);
  await vi.waitFor(() => expect(agentTexts(run)).toContain("ready"), wait);
  const path = join(run.folder, "test.jpg");
  writeFileSync(path, "abc");
  run.session.steer("a", "look", [
    { path, name: "test.jpg", kind: "image", mediaType: "image/jpeg", size: 3 },
  ]);
  run.session.interrupt();
  await turnEnd(run);
  expect(sent(run, "session/prompt")).toHaveLength(1);
  expect(run.events.some((e) => e.type === "message-pending")).toBe(false);
});

test("a saturated link leaves unsent work untaken and bounds unresolved receipts after the original reply", async () => {
  const run = await conversation();
  await run.session.startTurn("steer", []);
  await vi.waitFor(() => expect(agentTexts(run)).toContain("ready"), wait);
  run.session.steer("blocked", "/UNSAFE", []);
  for (let i = 0; i < 21; i++) run.session.steer(String(i), "same", []);
  await vi.waitFor(() => expect(sent(run, "session/prompt")).toHaveLength(16), wait);
  expect(
    run.events.filter((event) => event.type === "message-pending").map((event) => event.key),
  ).toEqual(Array.from({ length: 15 }, (_, i) => String(i)));
  for (let i = 1; i <= 4; i++) writeFileSync(join(run.folder, "step-" + i), "");
  await vi.waitFor(() => expect(run.raw.join("")).toContain("stopReason"), wait);
  expect(turnEnds(run)).toHaveLength(0);
  run.clock.advance(30_000);
  expect(await turnEnd(run)).toMatchObject({ outcome: "failed" });
  expect(run.events.filter((event) => event.type === "message-taken")).toHaveLength(0);
  await vi.waitFor(() => expect(exits(run)).toHaveLength(1), wait);
});

describe("the ACP tools handover", () => {
  const url = "http://127.0.0.1:4567/mcp";
  const offer = (name: string, id = name) => ({ name, url: url + "/s/" + id });
  function grant(servers: AdapterTools["servers"] = []) {
    return {
      url,
      token: randomBytes(32).toString("base64url"),
      servers,
      preAllowed: ["show_message"],
      release: vi.fn(),
      confirmServers: vi.fn(),
    };
  }
  const program = acpStandIn({ capabilities: ["http", "resume", "close"] });

  async function inspect(
    run: Opened,
    method: string,
    tools?: AdapterTools,
    selected: AdapterTools["servers"] = [],
  ) {
    const since = run.events.length;
    await run.session.startTurn("mcp-servers", []);
    expect(await turnEnd(run, since)).toMatchObject({ outcome: "done" });
    const servers = tools
      ? [{ name: "whaleshark", url }, ...selected].map(({ name, url }) => ({
          name,
          url,
          type: "http",
          headers: [{ name: "Authorization", value: "Bearer " + tools.token }],
        }))
      : [];
    const digest = createHash("sha256").update(JSON.stringify(servers)).digest("hex");
    expect(JSON.parse(agentTexts(run).at(-1)!)).toEqual({
      method,
      names: servers.map((server) => server.name),
      count: servers.length,
      digest,
      toolArgs: !!tools,
    });
    expect(sent(run, method)).toHaveLength(1);
    if (tools) {
      expect(JSON.stringify([run.events, run.raw, run.logs, run.drops]).includes(tools.token)).toBe(
        false,
      );
      expect(sent(run, method)[0]!.match(/"value":"\[token\]"/gu)).toHaveLength(servers.length);
    }
  }

  test("a reply ending with a possible token prefix keeps its ordinary final letters", async () => {
    const tools = grant();
    tools.token = "k" + tools.token.slice(1);
    const run = await openWith(toolsHooks, { program, tools });
    await run.session.startTurn("check", []);
    await turnEnd(run);
    const reply = run.events.flatMap((e) =>
      e.type === "item-added" && e.content.kind === "agent"
        ? [e.content.text]
        : e.type === "text-appended"
          ? [e.text]
          : [],
    );
    expect(reply.join("")).toBe("ok");
  });

  test.each(["resume", "load"] as const)(
    "Copilot receives no grant ahead of policy evidence on new or %s",
    async (route) => {
      let reference: string | undefined;
      for (const method of ["new", route]) {
        const tools = grant([offer("docs")]);
        const run = await openWith(
          { ...copilot, tools: true, relayedServers: true },
          {
            tools,
            reference,
            program: acpStandIn({
              version: minimumOf(copilot),
              capabilities: [route, "http", "close"],
            }),
          },
        );
        await inspect(run, "session/" + method);
        expect(tools.confirmServers.mock.calls).toEqual([[[]]]);
        expect(tools.release).toHaveBeenCalledOnce();
        expect(itemsOf(run, "notice")).toHaveLength(1);
        reference ??= run.events.find((e) => e.type === "reference")!.reference;
        await run.session.close();
        expect(tools.release).toHaveBeenCalledOnce();
      }
    },
  );

  test("a grant cannot enable an undeclared handover", async () => {
    const tools = grant();
    const run = await openWith({ ...acpTest, toolArgs: ["--with-tools"] }, { program, tools });
    expect(run.adapter).not.toHaveProperty("tools");
    expect(run.adapter.capabilities.relayedServers).toBe(false);
    await inspect(run, "session/new");
    expect(tools.confirmServers.mock.calls).toEqual([[[]]]);
    expect(tools.release).toHaveBeenCalledOnce();
    expect(itemsOf(run, "notice")).toHaveLength(1);
  });

  test("no grant adds no flags or servers", async () => {
    await inspect(await openWith(toolsHooks, { program }), "session/new");
  });

  test("new, resume and load use only their own grant for all turns", async () => {
    let reference: string | undefined;
    for (const method of ["new", "resume", "load"]) {
      const servers = Array.from({ length: 50 }, (_, i) =>
        offer("x".repeat(30) + String(i).padStart(2, "0")),
      );
      const tools = grant(servers);
      const run = await openWith(toolsHooks, {
        tools,
        reference,
        program:
          method === "load" ? acpStandIn({ capabilities: ["http", "load", "close"] }) : program,
      });
      await inspect(run, "session/" + method, tools, servers);
      reference ??= run.events.find((e) => e.type === "reference")?.reference;
      expect(reference).toBeDefined();
      await inspect(run, "session/" + method, tools, servers);
      expect(tools.confirmServers.mock.calls).toEqual([[servers.map((server) => server.name)]]);
      expect(tools.release).not.toHaveBeenCalled();
      await run.session.close();
      expect(tools.confirmServers).toHaveBeenLastCalledWith([]);
      expect(tools.release).toHaveBeenCalledOnce();
    }
  });

  test("only safe distinct relay names are confirmed, before the session request", async () => {
    const limit = offer("limit", "x".repeat(2048 - url.length - 3));
    const selected = [offer("first"), limit];
    const tools = grant([
      ...selected,
      offer("a_b"),
      offer("a-b"),
      offer("a_b", "different"),
      offer("conflict"),
      offer("x".repeat(33)),
      offer("1invalid"),
      offer("path", "../other"),
      { ...limit, name: "long", url: limit.url + "a" },
      { name: "foreign", url: "http://127.0.0.1:4568/mcp/s/name" },
    ]);
    const run = await openWith(
      { ...toolsHooks, serverAvailable: (name) => name !== "conflict" },
      { program, tools, startScript: "held-open" },
    );
    const started = inspect(run, "session/new", tools, selected);
    await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
    expect(tools.confirmServers).toHaveBeenCalledWith(["first", "limit"]);
    writeFileSync(join(run.folder, "release"), "");
    await started;
    expect(itemsOf(run, "notice")).toHaveLength(1);
    expect(run.logs.filter((line) => line.includes("Some MCP servers"))).toHaveLength(1);
  });

  test.each(["too many", "not supported"])(
    "%s relay offers keep only Whaleshark",
    async (reason) => {
      const tools = grant(
        Array.from({ length: reason === "too many" ? 51 : 1 }, (_, i) => offer("r" + i)),
      );
      const run = await openWith(
        { ...toolsHooks, relayedServers: reason === "too many" },
        { tools, program },
      );
      await inspect(run, "session/new", tools);
      expect(tools.confirmServers.mock.calls).toEqual([[[]]]);
      expect(tools.release).not.toHaveBeenCalled();
    },
  );

  test.each([
    "no HTTP",
    "own conflict",
    "normalised clash",
    "non-loopback",
    "bad port",
    "bad token",
  ])("%s withdraws everything and reports once", async (reason) => {
    const tools = grant([offer(reason === "normalised clash" ? "whale_shark" : "good")]);
    if (reason === "non-loopback") tools.url = "http://example.invalid:1234/mcp";
    if (reason === "bad port") tools.url = "http://127.0.0.1:65536/mcp";
    if (reason === "bad token") tools.token += "x";
    const run = await openWith(
      { ...toolsHooks, serverAvailable: () => reason !== "own conflict" },
      { tools, program: reason === "no HTTP" ? acpStandIn() : program },
    );
    await run.session.startTurn("mcp-servers", []);
    await turnEnd(run);
    expect(JSON.parse(agentTexts(run)[0]!)).toMatchObject({ count: 0, toolArgs: true });
    expect(tools.confirmServers.mock.calls).toEqual([[[]]]);
    expect(tools.release).toHaveBeenCalledOnce();
    expect(itemsOf(run, "notice")).toHaveLength(1);
    expect(run.logs.filter((line) => line.includes("could not take"))).toHaveLength(1);
    expect(run.adapter.tools).toBe("http");
    expect(run.adapter.capabilities.relayedServers).toBe(true);
  });

  test.each(["startup", "auth", "end-handover", "silent", "stop", "close"])(
    "%s revokes a pending handover without a late prompt",
    async (reason) => {
      const tools = grant([offer("one")]);
      const controlled = ["stop", "close"].includes(reason);
      const run = await openWith(toolsHooks, {
        tools,
        program,
        startScript: controlled ? "held-open" : reason,
      });
      const started = failure(run, "mcp-servers");
      if (controlled || reason === "silent") {
        await vi.waitFor(() => expect(sent(run, "session/new")).toHaveLength(1), wait);
        if (reason === "silent") {
          run.clock.advance(29999);
          expect(tools.release).not.toHaveBeenCalled();
          run.clock.advance(1);
        } else {
          if (reason === "stop") run.session.interrupt();
          else void run.session.close();
          expect(tools.release).toHaveBeenCalledOnce();
          writeFileSync(join(run.folder, "release"), "");
        }
      }
      if (controlled) expect(await started).toBeUndefined();
      else {
        expect(await started).toBeTruthy();
        expect(itemsOf(run, "notice")).toHaveLength(1);
      }
      await run.session.close();
      expect(tools.release).toHaveBeenCalledOnce();
      expect(tools.confirmServers).toHaveBeenLastCalledWith([]);
      expect(sent(run, "session/prompt")).toHaveLength(0);
      expect(sent(run, "session/new")).toHaveLength(reason === "startup" ? 0 : 1);
    },
  );

  test("invalid declarations are refused and relays require HTTP delivery", () => {
    const adapter = (extra: Partial<AcpHooks>) =>
      acpAdapter({ ...acpTest, ...extra }, { versions: acpVersions });
    expect(adapter({ relayedServers: true }).capabilities.relayedServers).toBe(false);
    for (const key of ["tools", "relayedServers", "mcpTool", "serverAvailable", "toolArgs"])
      expect(() => adapter({ [key]: 1 })).toThrow();
    expect(() => adapter({ toolArgs: ["é".repeat(2046)] })).not.toThrow();
    expect(() => adapter({ toolArgs: ["é".repeat(2046) + "a"] })).toThrow();
  });
});

describe("Grok Build", () => {
  const program = (capabilities: AcpStandInCapability[] = ["resume", "close"]) =>
    acpStandIn({ version: grokStandInVersion, capabilities });
  const open = (startScript?: string, reference?: string, capabilities?: AcpStandInCapability[]) =>
    openWith(grok, { program: program(capabilities), startScript, reference });
  const sent = (run: Opened) =>
    run.raw
      .filter((line) => line.startsWith("to the agent: "))
      .map((line) => (JSON.parse(line.slice(14)) as { method: string }).method);
  function expectUnusedReply(run: Opened) {
    const prompt = run.raw.find(
      (line) => line.startsWith("to the agent: ") && line.includes('"session/prompt"'),
    )!;
    const { id, params } = JSON.parse(prompt.slice(14)) as {
      id: number;
      params: { sessionId: string };
    };
    const reply = run.raw.find((line) => line.includes('"stopReason":"end_turn"'))!;
    const response = JSON.parse(reply) as { id: number; result: unknown };
    expect(response.id).toBe(id);
    expect(grok.promptTokens!(response.result, params.sessionId)).toMatchObject({ input: 16756 });
    expect(run.events.filter((event) => event.type === "usage")).toEqual([]);
  }

  test("a successful Grok prompt reply after session close records no usage", async () => {
    const run = await open(undefined, undefined, ["resume", "deaf-close"]);
    await run.session.startTurn("grok-usage after-close", []);
    await vi.waitFor(() => expect(agentTexts(run)).toEqual(["ok"]), wait);
    const closing = run.session.close();
    await vi.waitFor(() => expect(sent(run)).toContain("session/close"), wait);
    writeFileSync(join(run.folder, "step-1"), "");
    await vi.waitFor(() => expect(run.raw.join("")).toContain("stopReason"), wait);
    run.clock.advance(2000);
    await closing;
    expectUnusedReply(run);
  });

  test("a successful Grok prompt reply after cancellation records no usage", async () => {
    const run = await open();
    await run.session.startTurn("grok-usage after-cancel", []);
    await vi.waitFor(() => expect(agentTexts(run)).toEqual(["ok"]), wait);
    run.session.interrupt();
    await turnEnd(run);
    expect(sent(run)).toContain("session/cancel");
    expectUnusedReply(run);
  });

  const refusals = (run: Opened) => run.raw.filter((line) => line.includes('"refusal"'));
  async function waitForMethod(run: Opened, method: string, result: Promise<unknown>) {
    let finished = false;
    void result.then(() => {
      finished = true;
    });
    await vi.waitUntil(() => finished || sent(run).includes(method), wait);
    expect(sent(run)).toContain(method);
  }
  test("an automatic start allows a person to answer trust before the reply", async () => {
    const run = await open("start-auto-trust");
    const result = failure(run, "mode");
    const request = await vi.waitUntil(() => run.events.find((e) => e.type === "request"), wait);
    expect(sent(run)).toEqual(["initialize", "session/new"]);
    run.session.answer(request.key, { kind: "approval", choice: "0" });
    expect(await result).toBeUndefined();
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["default"]);
  });
  test.each(["plan", "bypassPermissions"])(
    "refuse %s immediately without an opening reply",
    async (mode) => {
      const run = await open("start-" + mode + "-held");
      const result = failure(run, "never");
      let finished = false;
      void result.then(() => {
        finished = true;
      });
      await vi.waitUntil(
        () => finished || run.raw.some((line) => line.includes("_x.ai/mcp_initialized")),
        wait,
      );
      if (!finished) run.clock.advance(30001);
      const policy = mode === "plan" ? "an unknown policy" : mode;
      expect(await result).toBe(acpTexts.unconfirmed(grok.name, "auto", policy));
      expect(refusals(run)).toEqual([JSON.stringify({ refusal: "mode-other", policy })]);
      expect(sent(run)).toEqual(["initialize", "session/new"]);
    },
  );
  test("a saved load suppresses earlier messages before the first prompt", async () => {
    const seed = await open();
    await seed.session.startTurn("mode", []);
    await turnEnd(seed);
    await seed.session.close();
    const run = await open(
      "start-auto",
      seed.events.find((e) => e.type === "reference")!.reference,
      ["load"],
    );
    await run.session.startTurn("mode", []);
    await turnEnd(run);
    expect(run.raw.join("")).toContain("2 updates of a replayed conversation were left out");
    expect(run.raw.join("")).not.toContain("Earlier");
    expect(agentTexts(run)).toEqual(["default"]);
    await run.session.close();
  });
  test("new and replacement processes receive distinct fresh callback registrations", async () => {
    const writes = vi.spyOn(AgentProcess.prototype, "write");
    try {
      for (const path of ["resume", "load"] as const) {
        const run = await open(undefined, undefined, [path]);
        await run.session.startTurn("mode", []);
        await turnEnd(run);
        expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
        await run.session.close();
      }
      const ids = writes.mock.calls.flatMap(([text]) => {
        const message = JSON.parse(text) as {
          params?: { _meta?: { "x.ai/hooks"?: { SessionStart: { hookCallbackIds: string[] }[] } } };
        };
        return (
          message.params?._meta?.["x.ai/hooks"]?.SessionStart.flatMap(
            (start) => start.hookCallbackIds,
          ) ?? []
        );
      });
      expect(ids.length).toBe(4);
      expect(ids.every((id) => /^[a-f0-9]{48}$/u.test(id))).toBe(true);
      expect(new Set(ids).size).toBe(4);
    } finally {
      writes.mockRestore();
    }
  });
  test.each(["resume", "load"] as const)(
    "a new automatic session reports usage once with %s available",
    async (path) => {
      const run = await open("start-auto", undefined, [path]);
      const usage = () => run.events.filter((event) => event.type === "usage");
      await run.session.startTurn("grok-usage", []);
      await turnEnd(run);
      expect(sent(run)).toEqual(["initialize", "session/new", "session/prompt"]);
      expect(run.logs.filter((line) => line.startsWith("Started the agent process"))).toHaveLength(
        1,
      );
      expect(usage()).toEqual([
        {
          type: "usage",
          model: "grok-4.7",
          input: 16756,
          output: 31,
          cacheRead: 2560,
          cacheWrite: 0,
          reasoning: 30,
          cost: null,
        },
      ]);
    },
    30000,
  );

  test.each(["auto", "default", "unknown", "bypassPermissions"])(
    "full access checks %s and omits both policy overrides",
    async (policy) => {
      const run = await open("start-" + policy);
      expect(await run.session.setMode("full-access")).toEqual({ outcome: "switched" });
      const result = await failure(run, "env");
      if (policy === "bypassPermissions") {
        expect(result).toBeUndefined();
        await turnEnd(run);
        expect(agentTexts(run).join("")).toContain(
          "args: agent --always-approve --no-leader stdio",
        );
      } else {
        expect(result).toBe(
          acpTexts.unconfirmed(
            grok.name,
            "full-access",
            policy === "unknown" ? "an unknown policy" : policy,
          ),
        );
        expect(sent(run)).toEqual(["initialize", "session/new"]);
      }
      expect(run.raw.join("")).not.toMatch(/autoMode|yoloMode/u);
    },
  );
  for (const mode of ["ask", "plan"]) {
    test.each(["switch", "confirm", "silent", "reply"])(
      mode + " at open requires confirmed default via %s",
      async (script) => {
        const run = await open("start-" + mode + "-" + script);
        const result = failure(run, "mode");
        if (script === "silent") {
          await waitForMethod(run, "session/set_mode", result);
          run.clock.advance(30001);
        }
        if (script === "silent" || script === "reply") {
          expect(await result).toBe(acpTexts.unconfirmed(grok.name, "auto", "default"));
          expect(sent(run)).not.toContain("session/prompt");
          expect(sent(run).includes("session/set_mode")).toBe(script === "silent");
        } else {
          expect(await result).toBeUndefined();
          await turnEnd(run);
          expect(sent(run)).toEqual([
            "initialize",
            "session/new",
            "session/set_mode",
            "session/prompt",
          ]);
        }
      },
    );
  }
  test.each([30000, 30001])("judge the automatic start at %i ms", async (ms) => {
    const run = await open("start-auto-late");
    const result = failure(run, "mode");
    await waitForMethod(run, "session/new", result);
    await vi.waitUntil(() => run.raw.some((line) => line.includes('"currentModeId"')), wait);
    run.clock.jump(ms);
    writeFileSync(join(run.folder, "release-new"), "");
    if (ms === 30000) {
      expect(await result).toBeUndefined();
      await turnEnd(run);
    } else {
      expect(await result).toBe(acpTexts.unconfirmed(grok.name, "auto", "auto"));
      expect(refusals(run)).toEqual(['{"refusal":"late","policy":"auto"}']);
    }
  });
  test.each(["start-drift", "start-drift-back", "start-plan-both"])(
    "the latest matching opening mode controls correction for %s",
    async (script) => {
      const run = await open(script);
      await run.session.startTurn("mode", []);
      await turnEnd(run);
      expect(sent(run)).toEqual([
        "initialize",
        "session/new",
        ...(script === "start-drift-back" ? [] : ["session/set_mode"]),
        "session/prompt",
      ]);
      expect(agentTexts(run)).toEqual(["default"]);
    },
  );
  test("a wrong correction reply prevents prompting", async () => {
    const run = await open("start-plan-wrong");
    expect(await failure(run, "never")).toContain("could not confirm");
    expect(sent(run)).toEqual(["initialize", "session/new", "session/set_mode"]);
  });
  test.each([30000, 30001])(
    "a correction is judged at the absolute opening deadline of 30000 ms, elapsed %i",
    async (ms) => {
      const run = await open("start-plan-delayed");
      const result = failure(run, "mode");
      await waitForMethod(run, "session/set_mode", result);
      run.clock.jump(ms);
      writeFileSync(join(run.folder, "release"), "");
      if (ms === 30000) {
        expect(await result).toBeUndefined();
        await turnEnd(run);
      } else {
        expect(await result).toContain("could not confirm");
        expect(sent(run)).not.toContain("session/prompt");
      }
    },
  );
  test("a correction gets only the remaining opening time", async () => {
    const run = await open("start-plan-budget");
    const result = failure(run, "mode");
    await waitForMethod(run, "session/new", result);
    run.clock.advance(20000);
    writeFileSync(join(run.folder, "release-start"), "");
    await waitForMethod(run, "session/set_mode", result);
    run.clock.advance(10001);
    await vi.waitFor(() => expect(refusals(run)).toHaveLength(1), { timeout: 2000 });
    expect(await result).toContain("could not confirm");
    expect(sent(run)).not.toContain("session/prompt");
  });
  test("replacement waits for process exit and exposes only the final close", async () => {
    const run = await open("start-hold-exit");
    await run.session.startTurn("mode", []);
    await turnEnd(run);
    expect(run.session.closing).toBe(false);
    expect(await run.session.setMode("auto")).toEqual({ outcome: "switched" });
    expect(sent(run)).toEqual(["initialize", "session/new", "session/prompt"]);
    writeFileSync(join(run.folder, "stand-in-script"), "start-default-new");
    const change = run.session.setMode("full-access");
    try {
      await vi.waitFor(() => expect(existsSync(join(run.folder, "closing"))).toBe(true), wait);
      expect(run.session.closing).toBe(false);
      expect(sent(run)).toEqual(["initialize", "session/new", "session/prompt", "session/close"]);
      expect(run.events.filter((event) => event.type === "exited")).toHaveLength(0);
      expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
    } finally {
      writeFileSync(join(run.folder, "release"), "");
    }
    expect(await change).toMatchObject({
      outcome: "failed",
      text: expect.stringContaining("reported default"),
    });
    expect(run.session.closing).toBe(true);
    expect(run.logs.filter((line) => line.includes("ended with"))).toHaveLength(2);
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(1);
    expect(await run.session.setMode("auto")).toMatchObject({ outcome: "failed" });
    await run.session.startTurn("never", []);
    await run.session.close();
    expect(sent(run).filter((m) => m === "session/prompt")).toHaveLength(1);
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(1);
  });
  test("a waiting prompt receives the replacement failure without reaching either process", async () => {
    const run = await open();
    await run.session.startTurn("mode", []);
    await turnEnd(run);
    writeFileSync(join(run.folder, "stand-in-script"), "start-default-new");
    const change = run.session.setMode("full-access");
    const prompt = failure(run, "never");
    expect(await change).toMatchObject({ outcome: "failed" });
    expect(await prompt).toContain("reported default");
    expect(sent(run).filter((m) => m === "session/prompt")).toHaveLength(1);
  });
  test("a follow-up waits for the replacement's matching start", async () => {
    const run = await open();
    await run.session.startTurn("mode", []);
    await turnEnd(run);
    const since = run.events.length;
    writeFileSync(join(run.folder, "stand-in-script"), "start-late");
    const changing = run.session.setMode("full-access");
    await waitForMethod(run, "session/resume", changing);
    expect(run.session.closing).toBe(false);
    expect(await run.session.setMode("full-access")).toMatchObject({ outcome: "failed" });
    const turn = run.session.startTurn("env", []);
    expect(sent(run).filter((m) => m === "session/prompt")).toHaveLength(1);
    writeFileSync(join(run.folder, "release"), "");
    expect(await changing).toEqual({ outcome: "switched" });
    expect(run.session.closing).toBe(false);
    await turn;
    await turnEnd(run, since);
    expect(agentTexts(run).join("")).toContain("agent --always-approve --no-leader stdio");
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(0);
    await run.session.close();
    expect(run.session.closing).toBe(true);
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(1);
  });
  test("detailed prompt failures use the turn text bound and remove controls", async () => {
    const run = await open();
    await run.session.startTurn("grok-pricing long", []);
    expect(await turnEnd(run)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: "a b" + "x".repeat(1996) + "…",
    });
  });
  test("closing during a mode change ends the replacement without prompting it", async () => {
    const run = await open();
    await run.session.startTurn("mode", []);
    await turnEnd(run);
    writeFileSync(join(run.folder, "stand-in-script"), "start-late");
    const change = run.session.setMode("full-access");
    await waitForMethod(run, "session/resume", change);
    await run.session.close();
    expect(await change).toMatchObject({ outcome: "failed" });
    expect(sent(run).filter((method) => method === "session/prompt")).toHaveLength(1);
    expect(run.events.filter((event) => event.type === "exited")).toHaveLength(1);
  });
  test("pricing errors show the detailed message without a limit stop or a gap request", async () => {
    const run = await open();
    await run.session.startTurn("grok-pricing", []);
    expect(await turnEnd(run)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: "This model is not included in your weekly usage. Buy credits or switch models.",
    });
    const since = run.events.length;
    await run.session.startTurn("grok-usage throttled", []);
    expect(await turnEnd(run, since)).toEqual({
      type: "turn-ended",
      outcome: "failed",
      error: "Quota exceeded",
    });
    expect(sent(run)).toEqual(["initialize", "session/new", "session/prompt", "session/prompt"]);
  });
  test("an automatic start followed by differing evidence is refused", async () => {
    const run = await open("start-auto-differing");
    expect(await failure(run, "never")).toBe(acpTexts.unconfirmed(grok.name, "auto", "default"));
    expect(sent(run)).toEqual(["initialize", "session/new"]);
    expect(refusals(run)).toEqual(['{"refusal":"differing","policy":"default"}']);
  });
  test("no advertised way to resume starts only one process", async () => {
    const run = await open("start-auto", undefined, []);
    expect(await failure(run, "never")).toBe(acpTexts.noResume(grok.name));
    expect(sent(run)).toEqual(["initialize"]);
    expect(run.events.some((e) => e.type === "reference")).toBe(false);
  });

  test("version, availability and trust are checked afresh", async () => {
    const clock = new TestClock();
    let current: AcpProgram | undefined;
    const adapter = acpAdapter(grok, { locate: () => current, clock });
    const check = () => adapter.check({ env: env(), signal: new AbortController().signal });
    expect(await check()).toMatchObject({ state: "missing", message: acpTexts.missing(grok.name) });
    current = program();
    expect(await check()).toEqual({ state: "ready", version: "2.0.13" });
    current = acpStandIn({ version: "grok 2.0.21 (87734434fd21, public 1.0.112) [unified]" });
    expect(await check()).toEqual({ state: "ready", version: "2.0.21" });
    current = acpStandIn({ version: "grok 2.0.12 (abc123, public 1.0.110)" });
    expect(await check()).toEqual({
      state: "outdated",
      version: "2.0.12",
      message: acpTexts.outdated(grok.name, "2.0.12", "2.0.13"),
    });
    await expect(openWith(grok, { program: current })).rejects.toThrow(
      acpTexts.tooOld(grok.name, "2.0.12", "2.0.13"),
    );
    current = acpStandIn({ version: "unreadable" });
    expect(await check()).toMatchObject({ state: "unknown" });
    current = acpStandIn({ version: "hang" });
    const hanging = check();
    clock.advance(10000);
    expect(await hanging).toMatchObject({ state: "unknown" });
    for (const reference of [undefined, "old"]) {
      await expect(openWith(grok, { program: current, trusted: false, reference })).rejects.toThrow(
        acpTexts.untrusted(grok.name),
      );
    }
  });

  test("only a person can answer forms at opening and during a turn", async () => {
    const run = await open("start-question");
    const started = failure(run, "question");
    for (const n of [0, 1]) {
      const pending = () => run.events.filter((e) => e.type === "request")[n];
      await vi.waitFor(
        () => expect(pending()).toMatchObject({ personOnly: true, details: { kind: "question" } }),
        wait,
      );
      if (n === 0) expect(sent(run)).not.toContain("session/prompt");
      run.session.answer(pending()!.key, {
        kind: "question",
        answers: null,
      });
    }
    expect(await started).toBeUndefined();
    await turnEnd(run);
    expect(run.raw.join("")).not.toContain("personOnly");
  }, 30000);

  test("a start line fits at 16 MiB but fails one byte over", async () => {
    const exact = await open("start-limit");
    expect(await failure(exact, "mode")).toBeUndefined();
    await turnEnd(exact);
    const over = await open("start-oversize");
    expect(await failure(over, "never")).toBe(acpTexts.unconfirmed(grok.name, "auto", "no policy"));
    expect(sent(over)).toEqual(["initialize", "session/new"]);
  }, 30000);

  test("a prompt cannot toggle the permission policy", async () => {
    const run = await open();
    for (const command of ["always-approve", "auto", "yolo", "permissions", "permission-mode"])
      expect(await failure(run, "/" + command + " on")).toBe(acpTexts.hidden(grok.name));
    expect(sent(run)).toEqual(["initialize", "session/new"]);
  });
  for (const path of ["new", "resume", "load"] as const) {
    async function savedReference() {
      if (path === "new") return undefined;
      const seed = await open();
      await seed.session.startTurn("mode", []);
      await turnEnd(seed);
      const reference = seed.events.find((e) => e.type === "reference")?.reference;
      expect(reference).toBeTruthy();
      await seed.session.close();
      return reference;
    }
    test(path + " checks the full-access start policy", async () => {
      const reference = await savedReference();
      for (const policy of ["auto", "default", "bypassPermissions"]) {
        const run = await open(
          "start-" + policy,
          reference,
          path === "load" ? ["load"] : ["resume"],
        );
        await run.session.setMode("full-access");
        const outcome = await failure(run, "mode");
        const admitted = policy === "bypassPermissions" || (path !== "new" && policy === "default");
        if (admitted) {
          expect(outcome).toBeUndefined();
          await turnEnd(run);
        } else expect(outcome).toBe(acpTexts.unconfirmed(grok.name, "full-access", policy));
        expect(sent(run)).toEqual([
          "initialize",
          "session/" + path,
          ...(admitted ? ["session/prompt"] : []),
        ]);
        await run.session.close();
      }
    });
    test.each(["start-eof", "start-plan-reply", "start-wrong-reply"])(
      path + " refuses %s without prompting",
      async (script) => {
        const run = await open(
          script,
          await savedReference(),
          path === "load" ? ["load"] : ["resume"],
        );
        expect(await failure(run, "never")).toMatch(/could not confirm auto/u);
        expect(sent(run)).toEqual(["initialize", "session/" + path]);
        expect(
          run.events.some((e) => e.type === "reference" || e.type === "conversation-gone"),
        ).toBe(false);
      },
    );
    test(path + " restores unsolicited plan mode", async () => {
      const run = await open(
        undefined,
        await savedReference(),
        path === "load" ? ["load"] : ["resume"],
      );
      await run.session.startTurn("report-plan", []);
      expect(await turnEnd(run)).toMatchObject({ outcome: "done" });
      expect(sent(run)).toEqual([
        "initialize",
        "session/" + path,
        "session/prompt",
        "session/set_mode",
      ]);
      expect(run.events).toContainEqual(
        expect.objectContaining({
          type: "item-added",
          content: { kind: "notice", text: acpTexts.modeChanged(grok.name) },
        }),
      );
    });
    test(
      path + " requires the matching start, in either order",
      async () => {
        const reference = await savedReference();
        const attempt = (script: string) =>
          open(script, reference, path === "load" ? ["load"] : ["resume", "load", "close"]);
        for (const script of ["default", "start-after", "start-auto", "start-auto-after"]) {
          const run = await attempt(script);
          expect(await failure(run, "env")).toBeUndefined();
          await turnEnd(run);
          expect(sent(run)).toEqual(["initialize", "session/" + path, "session/prompt"]);
          expect(agentTexts(run).join("")).toContain("args: agent --no-leader stdio");
          expect(agentTexts(run).join("")).not.toContain("Earlier");
          expect(run.raw.join("")).not.toMatch(/[a-f0-9]{48}|github.com\/copilot/u);
          expect(run.raw.join("")).toContain('"hookCallbackIds":["[private]"]');
          expect(run.raw.join("")).toContain('"yoloMode":false');
          expect(run.raw.join("")).toContain('"autoMode":false');
          await run.session.close();
        }
        for (const script of [
          "unknown",
          "plan",
          "bypassPermissions",
          "session",
          "callback",
          "differing",
          "malformed",
          "unadvertised",
          "missing",
          "late",
        ]) {
          const run = await attempt("start-" + script);
          const result = failure(run, "never");
          if (script === "missing" || script === "late") {
            await vi.waitFor(() => expect(sent(run)).toContain("session/" + path), wait);
            if (script === "late") {
              run.clock.jump(30001);
              writeFileSync(join(run.folder, "release"), "");
            } else run.clock.advance(30001);
          }
          expect(await result, script).toMatch(/could not confirm auto/u);
          await run.session.close();
          expect(sent(run), script).toEqual(
            script === "unadvertised" ? ["initialize"] : ["initialize", "session/" + path],
          );
          expect(run.events.some((e) => e.type === "conversation-gone")).toBe(false);
        }
      },
      60000,
    );
  }
  test("a missing resume path or a gone reference never creates a replacement", async () => {
    const run = await open("default", "missing", []);
    expect(await failure(run, "never")).toBe(acpTexts.noResume(grok.name));
    const gone = await open("default", "missing");
    expect(await failure(gone, "never")).toBe(acpTexts.conversationGone(grok.name));
    expect(sent(gone)).toEqual(["initialize", "session/resume"]);
  });
  test.each(["auth-initialize", "auth-other", "auth-duplicate", "auth-missing", "auth-terminal"])(
    "%s prevents silent startup",
    async (script) => {
      const run = await open(script);
      expect(await failure(run, "never")).toBe(acpTexts.signedOutTurn(grok.name));
      expect(sent(run)).toEqual(["initialize"]);
    },
  );
});

describe("ACP authentication metadata", () => {
  const hooks = { ...antigravity, authMethod: "silent", authMeta: { headless: true } };
  test("only a fixed JSON object with a method and at most 1 KiB is accepted", () => {
    const x = "é".repeat(508);
    expect(() => acpAdapter({ ...hooks, authMeta: { x } })).not.toThrow();
    for (const authMeta of [
      { x: x + "a" },
      null,
      [],
      1,
      "value",
      { x: undefined },
      { x: NaN },
      { x: () => 1 },
      new Date(),
    ]) {
      expect(() => acpAdapter({ ...hooks, authMeta: authMeta as AcpHooks["authMeta"] })).toThrow();
    }
    for (const authMethod of [undefined, "", "x".repeat(1025)])
      expect(() => acpAdapter({ ...hooks, authMethod })).toThrow();
    expect(() => acpAdapter({ ...hooks, authMethod: "x".repeat(1024) })).not.toThrow();
  });
  test.each([
    "auth-meta",
    "auth-terminal",
    "auth-duplicate",
    "auth-missing",
    "auth-required",
    "auth-refused",
  ])("%s", async (startScript) => {
    const run = await openWith(hooks, { startScript });
    const result = await failure(run, "default");
    if (startScript === "auth-meta") expect(result).toBeUndefined();
    else
      expect(result).toBe(
        startScript === "auth-refused" ? "Refused" : acpTexts.signedOutTurn(hooks.name),
      );
    const sent = run.raw.filter((l) => l.startsWith("to the agent: "));
    expect(sent[0]).not.toContain("headless");
    if (["auth-terminal", "auth-duplicate", "auth-missing"].includes(startScript))
      expect(sent).toHaveLength(1);
    else expect(sent[1]).toContain('"methodId":"silent","_meta":{"headless":true}');
  });
});

describe.each([copilot, grok])("$name sessionless model selection", (hooks) => {
  const program = (listing?: string) =>
    acpStandIn({
      version: minimumOf(hooks),
      capabilities: ["resume", "close", "conversation"],
      listing,
    });
  const list = (signal = new AbortController().signal, listing?: string) =>
    acpAdapter(hooks, { locate: () => program(listing) }).listModels({ env: env(), signal });
  const failureText = "The agent could not list its models.";
  test("only session selectors can confirm a choice or restore a refused pair", async () => {
    const run = await openWith(hooks, { program: program(), model: "two", thinkingLevel: "high" });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(agentTexts(run)).toEqual(["two high"]);
    expect(await run.session.setModel("three", "medium")).toEqual({ outcome: "switched" });
    expect(await run.session.setModel("missing", null)).toMatchObject({ outcome: "refused" });
    expect(await run.session.setModel("two", "minimal")).toMatchObject({ outcome: "refused" });
    expect(
      sent(run, "session/set_config_option").map((line) => JSON.parse(line.slice(14)).params.value),
    ).toEqual(["two", "high", "three", "medium", "two", "three", "medium"]);
    const since = run.events.length;
    await run.session.startTurn("models", []);
    await turnEnd(run, since);
    expect(agentTexts(run)).toEqual(["two high", "three medium"]);
    expect(await run.session.setModel(null, null)).toEqual({ outcome: "switched" });
  });
  test.each(["wrong-level-update", "wrong-level-reply"])(
    "conflicting model defaults and explicit level confirmations are refused with %s",
    async (startScript) => {
      const run = await openWith(hooks, { program: program(), startScript });
      await run.session.startTurn("models", []);
      await turnEnd(run);
      expect(await run.session.setModel("two", "high")).toMatchObject({ outcome: "refused" });
      expect(await run.session.setModel("one", "medium")).toMatchObject({ outcome: "refused" });
    },
  );
  test("resetting two/high restores the fresh model and its level", async () => {
    const run = await openWith(hooks, { program: program(), model: "two", thinkingLevel: "high" });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(await run.session.setModel(null, null)).toEqual({ outcome: "switched" });
    const since = run.events.length;
    await run.session.startTurn("models", []);
    await turnEnd(run, since);
    expect(agentTexts(run)).toEqual(["two high", "one low"]);
  });
  test.each(
    hooks === copilot ? ["model-permission-update", "model-permission-reply"] : ["start-plan"],
  )("the opening policy still gates a chosen model with %s", async (startScript) => {
    const run = await openWith(hooks, {
      program: program(),
      model: "two",
      thinkingLevel: "high",
      startScript,
    });
    await failure(run, "models");
    expect(run.raw.join("")).toContain(
      hooks === copilot ? '"currentValue":"on"' : '"refusal":"mode-other"',
    );
    expect(sent(run, "session/prompt")).toEqual([]);
  });
  test("missing or old programs and bad replies fail without a session", async () => {
    for (const located of [undefined, acpStandIn({ version: "0.0.1" })]) {
      await expect(
        acpAdapter(hooks, { locate: () => located }).listModels({
          env: env(),
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(failureText);
    }
    const cases =
      hooks === copilot
        ? [
            {},
            { result: { models: [] } },
            { result: { models: "private" } },
            { mode: "signed-out", result: { models: [{ id: "private" }] } },
            { mode: "refuse" },
            { mode: "error" },
            { stdout: 262145, result: { models: [{ id: "private" }] } },
          ]
        : [
            {},
            { availableModels: [] },
            { availableModels: "private" },
            { availableModels: [{ modelId: "bad id" }] },
          ];
    for (const value of cases) {
      writeFileSync(join(home, "models"), JSON.stringify(value));
      await expect(list()).rejects.toThrow(failureText);
    }
    if (hooks === grok) {
      writeFileSync(
        join(home, "models"),
        JSON.stringify({ availableModels: [{ modelId: "private" }] }),
      );
      await expect(list(undefined, "auth-other")).rejects.toThrow(failureText);
      await expect(list(undefined, "oversize")).rejects.toThrow(failureText);
    }
    expect(existsSync(join(home, ".acp-stand-in"))).toBe(false);
  });
  function expectGroupGone() {
    const { pid } = JSON.parse(readFileSync(join(home, "model-reads"), "utf8")) as { pid: number };
    expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  }

  test.each(["success", "bad reply"])(
    "the listing process group ends after %s",
    async (outcome) => {
      const valid =
        hooks === grok
          ? { currentModelId: "one", availableModels: [{ modelId: "one" }] }
          : { result: { models: [{ id: "one" }] } };
      writeFileSync(join(home, "models"), JSON.stringify(outcome === "success" ? valid : {}));
      if (outcome === "success") await expect(list()).resolves.toMatchObject([{ id: "one" }]);
      else await expect(list()).rejects.toThrow(failureText);
      expectGroupGone();
    },
  );

  test.each(["abort", "deadline"])(
    "%s while waiting for the list ends the process group",
    async (reason) => {
      writeFileSync(join(home, "models"), JSON.stringify({ mode: "hold" }));
      const controller = new AbortController();
      const reads = join(home, "model-reads");
      writeFileSync(reads, "");
      const ready = new Promise<void>((resolve) => {
        const watcher = watch(reads, () => {
          watcher.close();
          resolve();
        });
      });
      if (reason === "deadline") {
        const clock = new TestClock();
        const models = new AgentModels({
          clock,
          environment: async () => env(),
          check: async () => ({ state: "ready", version: minimumOf(hooks) }),
          log: () => {},
        });
        const adapter = acpAdapter(hooks, { locate: () => program("hold") });
        const listing = vi.spyOn(adapter, "listModels");
        const result = models.list(adapter);
        await ready;
        clock.advance(listModelsMs);
        await expect(result).rejects.toMatchObject({ code: "timed_out" });
        await expect(listing.mock.results[0]?.value).rejects.toThrow(failureText);
      } else {
        const result = list(controller.signal, "hold");
        await ready;
        controller.abort();
        await expect(result).rejects.toThrow(failureText);
      }
      expectGroupGone();
    },
  );
});

test("Grok uses the defaults from this initialization only when resetting a choice", async () => {
  const program = acpStandIn({
    version: grokStandInVersion,
    capabilities: ["resume", "conversation", "close"],
  });
  writeFileSync(
    join(home, "models"),
    JSON.stringify({
      currentModelId: "two",
      availableModels: [
        {
          modelId: "two",
          _meta: {
            supportsReasoningEffort: true,
            reasoningEfforts: [{ value: "high", label: "High", default: true }],
          },
        },
      ],
    }),
  );
  const run = await openWith(grok, { program });
  await run.session.startTurn("models", []);
  await turnEnd(run);
  expect(agentTexts(run)).toEqual(["one low"]);
  expect(sent(run, "session/set_config_option")).toEqual([]);
  expect(await run.session.setModel(null, null)).toEqual({ outcome: "switched" });
  const since = run.events.length;
  await run.session.startTurn("models", []);
  await turnEnd(run, since);
  expect(agentTexts(run)).toEqual(["one low", "two high"]);
});

test("Grok confirms model and thinking changes without repeating the opening mode", async () => {
  const run = await openWith(grok, {
    program: acpStandIn({ version: grokStandInVersion }),
    model: "two",
    thinkingLevel: "high",
  });
  const prompt = async () => {
    const since = run.events.length;
    await run.session.startTurn("models", []);
    await turnEnd(run, since);
  };
  await prompt();
  expect(await run.session.setModel("two", "low")).toEqual({ outcome: "switched" });
  await prompt();
  expect(await run.session.setModel("three", "medium")).toEqual({ outcome: "switched" });
  await prompt();
  expect(agentTexts(run)).toEqual(["two high", "two low", "three medium"]);
  expect(
    sent(run, "session/set_config_option").map(
      (line) => JSON.parse(line.slice(14)).params.configId,
    ),
  ).toEqual(["model", "reasoning_effort", "reasoning_effort", "model", "reasoning_effort"]);
});

test.each(["model-mode-reply", "model-mode-update"])(
  "Grok rejects policy drift on %s",
  async (startScript) => {
    const run = await openWith(grok, {
      program: acpStandIn({ version: grokStandInVersion }),
      startScript,
    });
    await run.session.startTurn("models", []);
    await turnEnd(run);
    expect(await run.session.setModel("two", "high")).toMatchObject({ outcome: "failed" });
    expect(sent(run, "session/set_config_option")).toHaveLength(1);
  },
);
