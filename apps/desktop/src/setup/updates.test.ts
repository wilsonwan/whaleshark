import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sessionsGoOnFeature, settingsEntityId } from "@whaleshark/protocol";
import { programDir, serverReleaseFileName } from "@whaleshark/server-release";
import { FakeSocket } from "../fake-socket";
import { ServerConnection } from "../server-connection";
import type { CarrierDeps } from "../ssh/carrier";
import { MachineRegistry } from "../ssh/machines";
import { MachineStore } from "../ssh/store";
import { entry, FakeChild, temporaryFolder } from "../ssh/test-support";
import { Setup } from "./actions";
import { LeftVersion } from "./left-version";
import { localRollback, Output, prefix, type localScript } from "./run";
import { probeScript, updateCodes } from "./scripts";
import { ServerUpdates } from "./updates";

const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const idle = { busy: false };

/** What a computer keeps between the visits of all apps. */
class Computer {
  current: string;
  update = "none";
  result = "none";
  canTake = true;
  refusal?: string;
  reachable = true;
  handed: { by: string; now: boolean; version: string }[] = [];
  staged = 0;
  installs = 0;
  missingStage?: () => void;
  holdProbe = vi.fn<() => Promise<void> | undefined>();
  asked: string[] = [];

  constructor(version: string) {
    this.current = version;
  }

  tell(state: string) {
    this.update = this.update.replace(/ (wait|download|install|check|undo) /, ` ${state} `);
  }

  end(result: string) {
    this.update = "none";
    this.result = result;
  }

  answer(script: string): { code: number; text: string } {
    if (!this.reachable) return { code: 1, text: "" };
    if (script === probeScript) return { code: 0, text: this.#facts() };
    const value = (name: string) => new RegExp(`^${name}='?([^'\n]*)'?$`, "m").exec(script)?.[1];
    const by = value("by");
    if (by) return this.#take(by, value("now") === "yes", value("replaces")!, value("version")!);
    if (!script.includes(`"$id" = '${this.update.split(" ")[0]}'`) && !script.includes("$stage"))
      return { code: updateCodes.changed, text: "CHANGED\n" };
    if (script.includes("HURRIED")) {
      this.asked.push("hurry");
      this.tell("install");
      return { code: 0, text: "HURRIED\n" };
    }
    if (script.includes("CANCELLED")) {
      this.asked.push("cancel");
      this.end(`cancelled ${this.update.split(" ")[3]}`);
      return { code: 0, text: "CANCELLED\n" };
    }
    if (script.includes("STEP download")) {
      this.staged += 1;
      return { code: 0, text: "STEP download\nSTAGED /staged\n" };
    }
    this.installs++;
    if (this.missingStage) {
      this.missingStage();
      return { code: updateCodes.missingStage, text: "" };
    }
    this.current = "2.0.0";
    return { code: 0, text: "" };
  }

  #take(by: string, now: boolean, replaces: string, version: string) {
    const there = this.update.split(" ")[0];
    if (there !== replaces) return { code: updateCodes.changed, text: "CHANGED\n" };
    if (!this.canTake || this.refusal) return { code: updateCodes.notTaken, text: "" };
    this.handed.push({ by, now, version });
    const id = String(this.handed.length).padStart(12, "a");
    this.update = `${id} ${by} wait ${version}`;
    return { code: 0, text: "HANDED\n" };
  }

  #facts() {
    return `os=Linux
arch=x86_64
libc=glibc 2.28
systemd=yes
linger=yes
fetch=curl
packages=apt
tools=sha256sum tar gzip
free=900000
current=${this.current}
service=yes
update=${this.update}
result=${this.result}
`;
  }
}

/** One app that knows one computer, over SSH or as its own. */
async function app(
  computer: Computer,
  { carries = "2.0.0", own = false }: { carries?: string; own?: boolean } = {},
) {
  const { path: home, remove } = await temporaryFolder();
  const id = own ? "local" : entry.id;
  const sockets: FakeSocket[] = [];
  const store = new MachineStore(home);
  store.write({ machines: own ? [] : [entry] });
  const connection = (machine: string) =>
    new ServerConnection({
      machine,
      app: { name: "app", version: carries },
      socket: "fake",
      random: () => 0,
      openCarrier: (events) => {
        const socket = new FakeSocket(events);
        if (machine === id) sockets.push(socket);
        return {
          write: (bytes) => socket.write(bytes),
          unsentBytes: () => 0,
          close: () => {
            socket.closed = true;
          },
        };
      },
    });
  const registry = new MachineRegistry({
    store,
    local: connection("local"),
    gate: { refresh: async () => ({ ok: true }) },
    connect: (machine) => connection(machine.id),
    describe: async () => ({ error: "unused" }),
  });
  const queued = vi.fn<() => void>();
  const opening = vi.fn<() => void>();
  const started = vi.fn<() => void>();
  const deps = {
    entry: () => entry,
    log: () => {},
    transport: {
      explainSetup: () => undefined,
      open: async () => {
        opening();
        return {
          ok: true,
          start: () => {
            started();
            const child = new FakeChild();
            child.stdin.end = (script: string) => {
              const command = script.slice(prefix.length, -1);
              const hold = command === probeScript ? computer.holdProbe() : undefined;
              void Promise.resolve(hold).then(() => {
                const { code, text } = computer.answer(command);
                child.out(`WHALESHARK-SETUP\n${text}`);
                if (code === updateCodes.notTaken && computer.refusal)
                  child.err(`WHALESHARK-SETUP\n${computer.refusal}\n`);
                child.end(code);
              });
              return 0;
            };
            return child as unknown as ChildProcess;
          },
        };
      },
    },
  } as unknown as CarrierDeps;
  const file = { size: 1, sha256: "a".repeat(64) };
  const install = vi.fn(async () => {
    computer.current = carries;
    return { ok: true as const };
  });
  const left = new LeftVersion(home);
  const setup = new Setup({
    home,
    env: { HOME: home },
    registry,
    commands: {
      get: () => (work) => {
        queued();
        return work(deps, registry.target(id)?.connection.state.state === "connected");
      },
    },
    local: own ? { version: carries, folder: "/release", install } : undefined,
    localScript: (async (_local, script, run) => {
      const { code, text } = computer.answer(script);
      const output = new Output(run);
      output.push(Buffer.from(text));
      return { code, output };
    }) as typeof localScript,
    release: {
      version: carries,
      files: {
        "linux-x64": { ...file, name: serverReleaseFileName(carries, "x64") },
        "linux-arm64": { ...file, name: serverReleaseFileName(carries, "arm64") },
      },
    },
    left,
  });
  const updates = new ServerUpdates({ registry, setup, left });
  registry.start();
  const work = { seq: 1 };
  const answered = new WeakSet<object>();
  const activityReplies: { code: string; version: string }[] = [];
  let activity: { busy: boolean } | undefined = idle;
  let setting: boolean | undefined;
  const sessions = new Map([["session", "idle"]]);
  const entities = () => [
    ...Array.from(sessions, ([id, state]) => ({
      kind: "session" as const,
      id,
      seq: work.seq,
      data: {
        agent: "fake",
        project: "p",
        title: "Paint the fence",
        state,
        created: 1,
        lastActivity: 1,
      },
    })),
    {
      kind: "settings" as const,
      id: settingsEntityId,
      seq: work.seq,
      data: {
        defaultPermissionMode: "ask",
        defaultProjectTrust: "ask",
        ...(setting !== undefined && { updateByItself: setting }),
      },
    },
  ];
  /** Lets the time pass, while the server there answers what it is asked. */
  async function pass(ms = 0) {
    for (let rest = ms; ; rest -= 1000) {
      for (let round = 0; round < 12; round++) {
        await advance();
        for (const request of sockets.at(-1)!.requests()) {
          if (answered.has(request)) continue;
          answered.add(request);
          const { id: of, method } = request;
          const socket = sockets.at(-1)!;
          if (method === "server.activity") {
            const reply = activity
              ? { result: activity }
              : { error: { code: "unknown_method", message: "too old" } };
            socket.send({ type: "reply", id: of, ...reply });
            activityReplies.push({
              code: reply.error?.code ?? "result",
              version: computer.current,
            });
          } else if (method === "directory.subscribe")
            socket.send({
              type: "reply",
              id: of,
              result: { epoch: "e", seq: work.seq, reset: true, entities: entities() },
            } as never);
        }
      }
      if (rest <= 0) return;
      await advance(Math.min(rest, 1000));
    }
  }
  return {
    home,
    id,
    updates,
    registry,
    install,
    left,
    pass,
    queued,
    opening,
    started,
    activityReplies,
    connections: () => sockets.length,
    stage: () => registry.list().find((machine) => machine.id === id)?.update,
    press: (...args: unknown[]) => updates.invoke("update", id, ...args),
    does: (state: "idle" | "working", session = "session") => {
      sessions.set(session, state);
      work.seq += 1;
      sockets.at(-1)!.send({
        type: "event",
        name: "directory.changed",
        data: { epoch: "e", previous: work.seq - 1, seq: work.seq, entities: entities() },
      } as never);
    },
    /** The server there answers, as the version that is installed or another. */
    async answers({
      version = computer.current,
      byItself,
      tells = idle,
      protocol,
      features,
    }: {
      features?: string[];
      version?: string;
      byItself?: boolean;
      tells?: { busy: boolean; midStep?: boolean } | "nothing";
      protocol?: number;
    } = {}) {
      setting = byItself;
      activity = tells === "nothing" ? undefined : tells;
      sockets.at(-1)!.hello(protocol, version, features);
      await pass();
    },
    drop: () => {
      sockets.at(-1)!.end();
      return advance();
    },
    async reconnects() {
      const before = sockets.length;
      while (sockets.length === before) await advance(500);
    },
    close: async () => {
      updates.close();
      registry.close();
      await remove();
    },
  };
}
type App = Awaited<ReturnType<typeof app>>;

const open: App[] = [];
async function opened(...args: Parameters<typeof app>) {
  const one = await app(...args);
  open.push(one);
  return one;
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  for (const one of open.splice(0)) await one.close();
});

const byPerson = { by: "person", now: false, version: "2.0.0" };
const alone = { by: "itself", now: false, version: "2.0.0" };

test("one press leaves the update to the computer, and the new server ends it", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer);
  await one.answers();
  expect(one.stage()).toEqual({ state: "older", asks: false });
  const pressed = one.press();
  await one.pass();
  expect((await pressed).ok).toBe(true);
  expect(computer.handed).toEqual([byPerson]);
  expect(one.stage()).toEqual({
    state: "waiting",
    busy: false,
    keepOpen: false,
    updateId: "aaaaaaaaaaa1",
  });
  computer.tell("install");
  await one.pass(3_000);
  expect(one.stage()).toEqual({ state: "updating", keepOpen: false });
  await one.drop();
  await one.reconnects();
  computer.current = "2.0.0";
  computer.end("done 2.0.0");
  await one.answers();
  expect(one.stage()).toBeUndefined();
});

test("a lost link alone does not advance a waiting update to restarting", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer);
  await one.answers();
  void one.press();
  await one.pass();
  const told = vi.fn();
  one.registry.machines.onChange(told);
  await one.drop();
  expect(one.stage()).toMatchObject({ state: "waiting", keepOpen: false });
  expect(told.mock.lastCall?.[0]).toEqual(one.registry.list());
});

test.each(["update", "hurryUpdate", "cancelUpdate"] as const)(
  "Disconnect during %s prevents the follow-up SSH check",
  async (action) => {
    const computer = new Computer("1.0.0");
    const one = await opened(computer);
    await one.answers();
    if (action !== "update") {
      void one.press();
      await one.pass();
    }
    const answer = computer.answer.bind(computer);
    vi.spyOn(computer, "answer").mockImplementation((script) => {
      const result = answer(script);
      if (script !== probeScript) {
        one.registry.disconnect(one.id);
        one.started.mockClear();
      }
      return result;
    });
    const reply = one.updates.invoke(action, one.id);
    await one.pass();
    expect(await reply).toMatchObject({ ok: true });
    expect(one.registry.target(one.id)?.active).toBe(false);
    expect(one.started).not.toHaveBeenCalled();
  },
);

test.each(["queued", "opening"] as const)(
  "Disconnect stops an update check while %s",
  async (when) => {
    const computer = new Computer("1.0.0");
    const one = await opened(computer);
    await one.answers();
    void one.press();
    await one.pass();
    await one.drop();
    one.queued.mockClear();
    one.opening.mockClear();
    one.started.mockClear();
    one[when].mockImplementationOnce(() => one.registry.disconnect(one.id));
    await one.pass(10_000);
    expect(one[when]).toHaveBeenCalledOnce();
    if (when === "queued") expect(one.opening).not.toHaveBeenCalled();
    expect(one.started).not.toHaveBeenCalled();
  },
);

test("a check that ends after Disconnect cannot reconnect the computer", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer);
  await one.answers();
  void one.press();
  await one.pass();
  await one.drop();
  let release!: () => void;
  const probe = new Promise<void>((resolve) => {
    release = resolve;
  });
  computer.holdProbe.mockReturnValue(probe);
  await one.pass(10_000);
  expect(computer.holdProbe).toHaveReturnedWith(probe);
  one.registry.disconnect(one.id);
  const connections = one.connections();
  computer.end("done 2.0.0");
  release();
  await one.pass();
  expect(one.registry.target(one.id)?.active).toBe(false);
  expect(one.connections()).toBe(connections);
});

test.each(["hurryUpdate", "cancelUpdate"] as const)(
  "%s leaves a replacement alone when a check finishes after the press",
  async (action) => {
    const computer = new Computer("1.0.0");
    const one = await opened(computer);
    await one.answers();
    void one.press();
    await one.pass();
    expect(one.stage()?.state).toBe("waiting");
    let release!: () => void;
    const check = new Promise<void>((resolve) => {
      release = resolve;
    });
    computer.holdProbe.mockReturnValueOnce(check);
    await one.pass(10_000);
    expect(computer.holdProbe).toHaveReturnedWith(check);
    const pressed = one.updates.invoke(action, one.id);
    computer.update = "bbbbbbbbbbbb person wait 2.0.0";
    release();
    await one.pass();
    expect(computer.asked).toEqual([]);
    expect(await pressed).toMatchObject({ ok: false });
  },
);

test("confirmation after a completed check cannot hurry the replacement", async () => {
  const computer = new Computer("1.0.0");
  computer.update = "aaaaaaaaaaaa person wait 2.0.0";
  const one = await opened(computer);
  await one.answers({ tells: { busy: true } });
  one.does("working");
  const shown = one.stage();
  if (shown?.state !== "waiting") throw Error();
  expect(await stops(one)).toEqual({ ok: true, busy: true });
  computer.update = "bbbbbbbbbbbb person wait 2.0.0";
  await one.pass(65_000);
  const pressed = one.updates.invoke("hurryUpdate", one.id, shown.updateId);
  await one.pass();
  expect(computer.asked).toEqual([]);
  expect(await pressed).toMatchObject({ ok: false });
  expect(one.stage()).toMatchObject({ updateId: "bbbbbbbbbbbb" });
});

test("while something runs there it waits, and can be hurried or cancelled", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer);
  await one.answers({ tells: { busy: true } });
  one.does("working");
  void one.press();
  await one.pass();
  expect(one.stage()).toEqual({
    state: "waiting",
    busy: true,
    keepOpen: false,
    updateId: "aaaaaaaaaaa1",
  });
  expect(await stops(one)).toEqual({ ok: true, busy: true });
  void one.updates.invoke("cancelUpdate", one.id);
  await one.pass();
  expect(computer.asked).toEqual(["cancel"]);
  expect(one.stage()).toEqual({ state: "older", asks: false });
  void one.press();
  await one.pass();
  void one.updates.invoke("hurryUpdate", one.id);
  await one.pass();
  expect(computer.asked).toEqual(["cancel", "hurry"]);
  expect(one.stage()).toEqual({ state: "updating", keepOpen: false });
});

test("resumable agents and terminal work both count", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer);
  await one.answers({ features: [sessionsGoOnFeature] });
  one.does("working");
  void one.press();
  await one.pass();
  expect(one.stage()).toEqual({
    state: "waiting",
    busy: true,
    keepOpen: false,
    updateId: "aaaaaaaaaaa1",
  });
  expect(await stops(one)).toEqual({ ok: true, busy: true });
  const other = await opened(new Computer("1.0.0"));
  await other.answers({ features: [sessionsGoOnFeature], tells: { busy: true } });
  expect(await stops(other)).toEqual({ ok: true, busy: true });
});

async function stops(one: App) {
  const reply = one.updates.invoke("updateStops", one.id);
  await one.pass();
  return reply;
}

test("work that begins while it waits is told on the row", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer);
  await one.answers();
  void one.press();
  await one.pass();
  one.does("working");
  await one.pass();
  expect(one.stage()).toEqual({
    state: "waiting",
    busy: true,
    keepOpen: false,
    updateId: "aaaaaaaaaaa1",
  });
});

test("a download stays in preparation until the wait and restart follow", async () => {
  const computer = new Computer("1.0.0");
  computer.update = "aaaaaaaaaaaa person download 2.0.0";
  const one = await opened(computer);
  await one.answers();
  one.does("working");
  await one.pass();
  expect(one.stage()).toMatchObject({ phase: "preparing" });
  computer.tell("wait");
  await one.pass(3000);
  expect(one.stage()?.state).toBe("waiting");
  for (const state of ["check", "undo"]) {
    computer.tell(state);
    await one.pass(3000);
    expect(one.stage()).toMatchObject({ phase: "restarting" });
  }
});

test("an update that was left there shows in an app that opens later", async () => {
  const computer = new Computer("1.0.0");
  computer.update = "aaaaaaaaaaaa person wait 2.0.0";
  const one = await opened(computer);
  await one.answers();
  expect(one.stage()).toEqual({
    state: "waiting",
    busy: false,
    keepOpen: false,
    updateId: "aaaaaaaaaaaa",
  });
  expect(computer.handed).toEqual([]);
});

test("a refused automatic update explains why and can be retried", async () => {
  const computer = new Computer("1.0.0");
  computer.refusal = "The program folder cannot be used.";
  const one = await opened(computer);
  await one.answers({ byItself: true });
  expect(one.stage()).toMatchObject({
    state: "failed",
    problem: expect.stringContaining(computer.refusal),
  });
  computer.refusal = undefined;
  void one.press();
  await one.pass();
  expect(computer.handed).toEqual([byPerson]);
});

test("a server that did not start is told with a way to try again", async () => {
  const computer = new Computer("1.0.0");
  computer.result = "failed 2.0.0 The new server did not start.";
  const one = await opened(computer);
  await one.answers({ byItself: true });
  await one.pass(120_000);
  expect(computer.handed).toEqual([]);
  expect(one.stage()).toEqual({
    state: "failed",
    problem: "The new server did not start.",
    asks: false,
  });
  void one.press();
  await one.pass();
  expect(computer.handed).toEqual([byPerson]);
});

test("with the setting on, it is left there without a press, and only once", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer);
  await one.answers({ byItself: true });
  await one.pass(130_000);
  expect(computer.handed).toEqual([alone]);
  expect(one.stage()).toEqual({
    state: "waiting",
    automatic: true,
    busy: false,
    keepOpen: false,
    updateId: "aaaaaaaaaaa1",
  });
});

test.each([
  ["the setting is off", "1.0.0", "none", false],
  ["the server has no such setting", "1.0.0", "none", undefined],
  ["the server is of another channel", "1.0.0-nightly.20261223.1", "none", true],
  ["the server was built by a person", "1.0.0+mine", "none", true],
  ["the version failed there", "1.0.0", "failed 2.0.0 It did not start.", true],
  ["a person went back from the version", "1.0.0", "undone 2.0.0", true],
  ["a person cancelled the version", "1.0.0", "cancelled 2.0.0", true],
  ["the server is newer than the app", "3.0.0", "none", true],
])("it does not begin by itself when %s", async (_why, version, result, byItself) => {
  const computer = new Computer(version);
  computer.result = result;
  const one = await opened(computer);
  await one.answers({ byItself });
  await one.pass(130_000);
  expect(computer.handed).toEqual([]);
  expect(one.stage()?.state).toBe(
    version === "3.0.0" ? undefined : result.startsWith("failed") ? "failed" : "older",
  );
});

test("local settings can cancel an update left by a newer phone", async () => {
  const computer = new Computer("1.5.0");
  computer.update = "aaaaaaaaaaa1 itself wait 2.0.0";
  const one = await opened(computer, { carries: "1.5.0", own: true });
  await one.answers();
  expect((await one.updates.invoke("probe", one.id, "background")).ok).toBe(true);
  await one.pass();
  expect(one.stage()).toMatchObject({
    state: "waiting",
    updateId: "aaaaaaaaaaa1",
    automatic: true,
    busy: false,
  });
  expect((await one.updates.invoke("cancelUpdate", one.id, "aaaaaaaaaaa1")).ok).toBe(true);
  expect(computer.asked).toEqual(["cancel"]);
});

test("an app matching the current server can cancel a newer update before rollback", async () => {
  const computer = new Computer("1.5.0");
  const newer = await opened(computer);
  await newer.answers({ byItself: true });
  const current = await opened(computer, { carries: "1.5.0" });
  await current.answers({ byItself: true });
  const probe = current.updates.invoke("probe", current.id);
  await current.pass();
  expect((await probe).ok).toBe(true);
  expect(current.stage()).toMatchObject({ state: "waiting", updateId: "aaaaaaaaaaa1" });
  const cancel = current.updates.invoke("cancelUpdate", current.id, "aaaaaaaaaaa1");
  await current.pass();
  expect((await cancel).ok).toBe(true);
  expect(computer.result).toBe("cancelled 2.0.0");
  expect(current.stage()).toBeUndefined();

  const local = { home: current.home, env: { HOME: current.home } };
  const program = programDir(local);
  const result = join(program, ".update-result");
  mkdirSync(join(program, computer.current), { recursive: true });
  mkdirSync(join(program, "1.0.0"));
  symlinkSync(computer.current, join(program, "current"));
  writeFileSync(result, computer.result + "\n");
  writeFileSync(
    join(program, computer.current, "node"),
    `#!/bin/sh
cd "$HOME/.local/share/whaleshark/server" || exit 1
ln -sfn 1.0.0 current
echo 'undone 1.5.0 ' > .update-result
`,
    { mode: 0o700 },
  );
  const rolled = await localRollback(local, {
    action: "rollback",
    signal: new AbortController().signal,
    progress: () => {},
  });
  expect(rolled.code).toBe(0);
  computer.current = readlinkSync(join(program, "current"));
  expect(computer.current).toBe("1.0.0");
  computer.result = readFileSync(result, "utf8").trim();
  expect(computer.result).toBe("cancelled 2.0.0");
  for (const app of [newer, current]) {
    await app.drop();
    await app.reconnects();
    await app.answers({ byItself: true });
    await app.pass(130_000);
  }
  expect(computer.handed).toEqual([alone]);
  const later = await opened(computer, { carries: "2.1.0" });
  await later.answers({ byItself: true });
  expect(computer.handed).toEqual([alone, { ...alone, version: "2.1.0" }]);
});

test("an older app leaves a newer server and a newer update alone", async () => {
  const computer = new Computer("1.0.0");
  const newer = await opened(computer, { carries: "2.0.0" });
  await newer.answers({ byItself: true });
  await newer.pass();
  const older = await opened(computer, { carries: "1.5.0" });
  await older.answers({ byItself: true });
  await older.pass(130_000);
  void older.press();
  await older.pass();
  expect(computer.handed).toEqual([alone]);
  expect(older.stage()).toEqual({
    state: "waiting",
    automatic: true,
    busy: false,
    keepOpen: false,
    updateId: "aaaaaaaaaaa1",
  });
});

test.each([
  ["a manual update", "person wait"],
  ["an automatic download", "itself download"],
])(
  "an automatic handover leaves %s found on the second probe alone",
  async (_description, state) => {
    const computer = new Computer("1.0.0");
    const other = `bbbbbbbbbbbb ${state} 1.5.0`;
    computer.holdProbe.mockReturnValueOnce(undefined).mockImplementationOnce(() => {
      computer.update = other;
      return undefined;
    });
    const newer = await opened(computer);
    await newer.answers({ byItself: true });
    await newer.pass();
    expect(computer.update).toBe(other);
    expect(computer.handed).toEqual([]);
  },
);

test("a newer app replaces the update that an older one left by itself", async () => {
  const computer = new Computer("1.0.0");
  const older = await opened(computer, { carries: "1.5.0" });
  await older.answers({ byItself: true });
  await older.pass();
  const newer = await opened(computer, { carries: "2.0.0" });
  await newer.answers({ byItself: true });
  await newer.pass();
  expect(computer.handed).toEqual([{ ...alone, version: "1.5.0" }, alone]);
});

test("a refused replacement keeps the waiting update and can be retried", async () => {
  const computer = new Computer("1.0.0");
  computer.update = "aaaaaaaaaaaa itself wait 1.5.0";
  computer.refusal = "The program folder cannot be used.";
  const one = await opened(computer);
  await one.answers({ byItself: true });
  await one.pass();
  expect(one.stage()).toMatchObject({
    state: "waiting",
    updateId: "aaaaaaaaaaaa",
    problem: expect.stringContaining(computer.refusal),
  });
  computer.refusal = undefined;
  void one.press();
  await one.pass();
  expect(computer.handed).toEqual([byPerson]);
  expect(one.stage()).toMatchObject({ state: "waiting", updateId: "aaaaaaaaaaa1" });
  expect(one.stage()).not.toHaveProperty("problem");
});

test("two apps that press at once make one update", async () => {
  const computer = new Computer("1.0.0");
  const [one, two] = [await opened(computer), await opened(computer)];
  await one.answers();
  await two.answers();
  void one.press();
  void two.press();
  await one.pass();
  await two.pass();
  expect(computer.handed).toHaveLength(1);
  expect(one.stage()?.state).toBe("waiting");
  expect(two.stage()?.state).toBe("waiting");
});

test("an automatic wait tracks terminal work even without an agent", async () => {
  const one = await opened(new Computer("1.0.0"));
  const activity = { busy: true };
  await one.answers({ byItself: true, tells: activity });
  expect(one.stage()).toMatchObject({ automatic: true, busy: true });
  activity.busy = false;
  await one.pass(3000);
  expect(one.stage()).toMatchObject({ automatic: true, busy: false });
});

test.each([true, false])(
  "Update now while keeping the app open with resumable sessions %s",
  async (resumable) => {
    const computer = new Computer("1.0.0");
    computer.canTake = false;
    const one = await opened(computer);
    await one.answers({ features: resumable ? [sessionsGoOnFeature] : [] });
    one.does("working");
    void one.press();
    await one.pass();
    expect(computer.current).toBe("1.0.0");
    const hurry = one.updates.invoke("hurryUpdate", one.id);
    await one.pass();
    expect((await hurry).ok).toBe(resumable);
    expect(computer.current).toBe(resumable ? "2.0.0" : "1.0.0");
  },
);

test("a computer that cannot do it alone is updated from here, and says to stay", async () => {
  const computer = new Computer("1.0.0");
  computer.canTake = false;
  const one = await opened(computer);
  await one.answers();
  one.does("working");
  void one.press();
  await one.pass();
  expect(computer.staged).toBe(1);
  expect(one.stage()).toEqual({ state: "waiting", busy: true, keepOpen: true });
  const phases: string[] = [];
  one.registry.machines.onChange(() => {
    const stage = one.stage();
    const phase =
      stage?.state === "updating" ? (stage.phase ?? "installing") : (stage?.state ?? "done");
    if (phases.at(-1) !== phase) phases.push(phase);
  });
  one.does("idle");
  await one.pass();
  expect(computer.current).toBe("2.0.0");
  expect(phases.slice(phases.indexOf("installing"))).toEqual(["installing", "restarting"]);
  await one.drop();
  await one.reconnects();
  await one.answers();
  expect(one.stage()).toBeUndefined();
});

test.each(["idle", "now"])(
  "a waiting update resumes after Disconnect and Connect: %s",
  async (when) => {
    const computer = new Computer("1.0.0");
    computer.canTake = false;
    const one = await opened(computer);
    await one.answers({ tells: { busy: true } });
    void one.press();
    await one.pass();
    expect(one.stage()).toMatchObject({ state: "waiting", keepOpen: true });
    one.registry.disconnect(one.id);
    one.registry.connect(one.id);
    await one.answers({ tells: { busy: when === "now" } });
    if (when === "now") {
      expect(one.stage()).toMatchObject({ state: "waiting", keepOpen: true });
      const hurry = one.updates.invoke("hurryUpdate", one.id);
      await one.pass();
      expect(await hurry).toMatchObject({ ok: true });
    }
    expect(computer.current).toBe("2.0.0");
    expect(computer.staged).toBe(1);
  },
);

test.each(["before", "during"])(
  "an update kept open waits for a download started %s staging",
  async (when) => {
    const computer = new Computer("1.0.0");
    computer.canTake = false;
    const one = await opened(computer);
    let finished = false;
    await one.answers({
      tells: {
        get busy() {
          return !finished && (when === "before" || computer.staged > 0);
        },
      },
    });
    void one.press();
    await one.pass(70_000);
    expect(computer.current).toBe("1.0.0");
    expect(one.stage()).toMatchObject({ state: "waiting", keepOpen: true });
    finished = true;
    await one.pass(2_000);
    expect(computer.current).toBe("2.0.0");
  },
);

test("a step still in progress holds the install until its first idle reply", async () => {
  const computer = new Computer("1.0.0");
  computer.canTake = false;
  const one = await opened(computer);
  const activity = { busy: false, midStep: true };
  await one.answers({ tells: activity });
  void one.press();
  await one.pass(70000);
  expect(one.stage()?.state).toBe("waiting");
  expect(await stops(one)).toEqual({ ok: true, busy: true });
  activity.midStep = false;
  await one.pass(2000);
  expect(computer.current).toBe("2.0.0");
});

test("a kept-open update can still be hurried during a download", async () => {
  const computer = new Computer("1.0.0");
  computer.canTake = false;
  const one = await opened(computer);
  await one.answers({ tells: { busy: true } });
  void one.press();
  await one.pass();
  expect(computer.current).toBe("1.0.0");
  expect(one.stage()).toMatchObject({ state: "waiting", keepOpen: true });
  expect(await stops(one)).toEqual({ ok: true, busy: true });
  const hurry = one.updates.invoke("hurryUpdate", one.id);
  await one.pass();
  expect(await hurry).toMatchObject({ ok: true });
  expect(computer.current).toBe("2.0.0");
});

test("a kept-open update still works without server activity support", async () => {
  const computer = new Computer("1.0.0");
  computer.canTake = false;
  const one = await opened(computer);
  await one.answers({ tells: "nothing" });
  void one.press();
  await one.pass();
  expect(one.activityReplies).toContainEqual({ code: "unknown_method", version: "1.0.0" });
  expect(computer.current).toBe("2.0.0");
});

test("a server that is too old to talk to asks first, and is then updated at once", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer);
  await one.answers({ protocol: 0 });
  expect(one.stage()).toEqual({ state: "older", asks: true });
  void one.press("now");
  await one.pass();
  expect(computer.handed).toEqual([{ ...byPerson, now: true }]);
});

test.each([
  ["runs", {}],
  ["is too old to talk to", { protocol: 0 }],
])(
  "a server that %s while a newer one is installed there is not called older",
  async (_why, how) => {
    const computer = new Computer("1.0.0");
    const one = await opened(computer);
    await one.answers(how);
    expect(one.stage()?.state).toBe("older");
    computer.current = "3.0.0";
    void one.press();
    await one.pass();
    expect(computer.handed).toEqual([]);
    expect(one.stage()).toBeUndefined();
  },
);

test("this computer follows its app without a word about it in its settings", async () => {
  const computer = new Computer("1.0.0");
  const one = await opened(computer, { own: true });
  await one.answers();
  await one.pass();
  expect(computer.handed).toEqual([alone]);
});

test.each(["off", "without activity", "left"] as const)(
  "this computer keeps its server when it is %s",
  async (why) => {
    const computer = new Computer("1.0.0");
    const one = await opened(computer, { own: true });
    if (why === "left") one.left.leave("2.0.0");
    await one.answers({
      ...(why === "off" && { byItself: false }),
      ...(why === "without activity" && { tells: "nothing" as const }),
    });
    await one.pass(130_000);
    expect(computer.handed).toEqual([]);
    expect(one.stage()).toEqual({ state: "older", asks: false });
  },
);

test.each([
  ["update", "later"],
  ["update", "now", "now"],
  ["hurryUpdate", "now"],
])("%s refuses what it does not know", async (action, ...args) => {
  const one = await opened(new Computer("1.0.0"));
  await one.answers();
  expect((await one.updates.invoke(action, one.id, ...args)).ok).toBe(false);
  expect((await one.updates.invoke(action, "ffffffffffff")).ok).toBe(false);
});

test("a queued hurry leaves work started after the idle check alone", async () => {
  const computer = new Computer("1.0.0");
  computer.update = "aaaaaaaaaaaa person wait 2.0.0";
  const one = await opened(computer);
  await one.answers();
  expect(await stops(one)).toEqual({ ok: true, busy: false });
  let release!: () => void;
  const check = new Promise<void>((resolve) => {
    release = resolve;
  });
  computer.holdProbe.mockReturnValueOnce(check);
  await one.pass(10_000);
  expect(computer.holdProbe).toHaveReturnedWith(check);
  const pressed = one.updates.invoke("hurryUpdate", one.id, "aaaaaaaaaaaa");
  one.does("working");
  release();
  await one.pass();
  expect(computer.asked).toEqual([]);
  expect(await pressed).toMatchObject({ ok: false });
});

test("an older running server finishes the installed release after work ends", async () => {
  const computer = new Computer("2.0.0");
  const one = await opened(computer);
  await one.answers({ version: "1.0.0" });
  one.does("working");
  void one.press();
  await one.pass();
  expect(one.stage()).toMatchObject({ state: "waiting", keepOpen: true });
  one.does("idle");
  await one.pass(3000);
  expect(computer.staged).toBe(1);
  expect(computer.installs).toBe(1);
});

test("a missing waiting bundle is downloaded again and checks for new work", async () => {
  const computer = new Computer("1.0.0");
  computer.canTake = false;
  const one = await opened(computer);
  const activity = { busy: true };
  await one.answers({ tells: activity });
  void one.press();
  await one.pass();
  computer.missingStage = () => {
    activity.busy = true;
    if (computer.installs === 2) computer.missingStage = undefined;
  };
  activity.busy = false;
  await one.pass(4000);
  expect(computer.staged).toBe(2);
  expect(computer.current).toBe("1.0.0");
  activity.busy = false;
  await one.pass(4000);
  expect(computer.staged).toBe(3);
  expect(computer.current).toBe("1.0.0");
  activity.busy = false;
  await one.pass(4000);
  expect(computer.current).toBe("2.0.0");
});

test("a confirmed older protocol can finish a pending restart", async () => {
  const computer = new Computer("2.0.0");
  const one = await opened(computer);
  await one.answers({ version: "1.0.0", protocol: 0 });
  void one.press("now");
  await one.pass();
  expect(computer.installs).toBe(1);
});

test.each([true, false])(
  "new terminal work after an idle check blocks a hurry with handover %s",
  async (canTake) => {
    const computer = new Computer("1.0.0");
    computer.canTake = canTake;
    const one = await opened(computer);
    const activity = { busy: true };
    await one.answers({ tells: activity });
    void one.press();
    await one.pass();
    activity.busy = false;
    expect(await stops(one)).toEqual({ ok: true, busy: false });
    activity.busy = true;
    void one.updates.invoke("hurryUpdate", one.id);
    await one.pass();
    expect(computer.asked).toEqual([]);
    expect(computer.installs).toBe(0);
  },
);

test("a fresh directory must contain only the sessions confirmed for interruption", async () => {
  const computer = new Computer("1.0.0");
  computer.update = "aaaaaaaaaaaa person wait 2.0.0";
  const one = await opened(computer);
  await one.answers();
  one.does("idle", "other");
  one.does("working");
  expect(await stops(one)).toEqual({ ok: true, busy: true });
  one.queued.mockImplementationOnce(() => one.does("working", "other"));
  const pressed = one.updates.invoke("hurryUpdate", one.id, "aaaaaaaaaaaa");
  await one.pass();
  expect(await pressed).toMatchObject({ ok: false });
  expect(computer.asked).toEqual([]);
});

test.each(["agent", "queue"])(
  "new terminal work blocks a hurry after the %s check",
  async (when) => {
    const computer = new Computer("1.0.0");
    computer.update = "aaaaaaaaaaaa person wait 2.0.0";
    const one = await opened(computer);
    const activity = { busy: false };
    await one.answers({ tells: activity });
    if (when === "agent") one.does("working");
    expect(await stops(one)).toEqual({ ok: true, busy: when === "agent" });
    if (when === "agent") activity.busy = true;
    else
      one.queued.mockImplementationOnce(() => {
        activity.busy = true;
      });
    const pressed = one.updates.invoke("hurryUpdate", one.id, "aaaaaaaaaaaa");
    await one.pass();
    expect(computer.asked).toEqual([]);
    expect(await pressed).toMatchObject({ ok: false });
  },
);

test("a confirmed agent can be interrupted during its own step", async () => {
  const computer = new Computer("1.0.0");
  computer.update = "aaaaaaaaaaaa person wait 2.0.0";
  const one = await opened(computer);
  await one.answers({ tells: { busy: false, midStep: true } });
  one.does("working");
  expect(await stops(one)).toEqual({ ok: true, busy: true });
  const pressed = one.updates.invoke("hurryUpdate", one.id, "aaaaaaaaaaaa");
  await one.pass();
  expect(await pressed).toMatchObject({ ok: true });
  expect(computer.asked).toEqual(["hurry"]);
});
