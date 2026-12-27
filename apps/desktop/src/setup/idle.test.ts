import { getEventListeners } from "node:events";
import { sessionsGoOnFeature } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import { duplexPair } from "node:stream";
import type { Server } from "node:net";
import { ask } from "../ssh/askpass-client";
import { AskpassServer, type Prompt } from "../ssh/askpass-server";
import { FakeSocket } from "../fake-socket";
import { ServerConnection } from "../server-connection";
import { serverReleaseFileName } from "@whaleshark/server-release";
import { sshCarrier } from "../ssh/carrier";
import { entry, fakeSpawn, temporaryFolder } from "../ssh/test-support";
import { MachineStore } from "../ssh/store";
import { MachineRegistry } from "../ssh/machines";
import { Setup } from "./actions";
import { LeftVersion } from "./left-version";

const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
async function fixture() {
  const { path: home, remove } = await temporaryFolder();
  const activity = { busy: false };
  const sockets: FakeSocket[] = [];
  const remote: FakeSocket[] = [];
  const store = new MachineStore(home);
  store.write({ machines: [entry] });
  function connection(machine: string) {
    const server = new ServerConnection({
      machine,
      app: { name: "app", version: "2.0.0" },
      socket: "fake",
      random: () => 0,
      openCarrier: (events) => {
        const fake = new FakeSocket(events);
        (machine === "local" ? sockets : remote).push(fake);
        return {
          write: (b) => fake.write(b),
          unsentBytes: () => 0,
          close: () => {
            fake.closed = true;
          },
        };
      },
    });
    const request = server.request.bind(server);
    vi.spyOn(server, "request").mockImplementation((method, ...args) =>
      method === "server.activity"
        ? Promise.resolve({ outcome: "result", machine, connection: 1, result: activity })
        : request(method, ...args),
    );
    return server;
  }
  const local = connection("local");
  const registry = new MachineRegistry({
    store,
    local,
    gate: { refresh: async () => ({ ok: true }) },
    connect: ({ id }) => connection(id),
    describe: async () => ({ error: "unused" }),
  });
  const install = vi.fn(async () => ({ ok: true as const, message: "Skipped menu entry" }));
  const setup = new Setup({
    home,
    env: { HOME: home },
    registry,
    commands: new WeakMap(),
    local: { version: "2.0.0", install },
    left: new LeftVersion(home),
  });
  const socket = () => sockets.at(-1)!;
  const requests = () => socket().requests();
  const sent = vi.fn();
  registry.server.attachPage({ state: () => {}, event: sent });
  registry.start();
  socket().hello(undefined, "1.0.0");
  await advance();
  const command = { id: "b", kind: "command", text: "pnpm test", since: 1, canStop: true };
  /** `background` is a state for a session that rests while a command of it still runs. */
  const entities = (state: string, seq: number) => [
    {
      kind: "session",
      id: "session",
      seq,
      data: {
        agent: "fake",
        project: "p",
        title: "s",
        state: state === "background" ? "done" : state,
        ...(state === "background" && { background: [command] }),
        created: 1,
        lastActivity: 1,
      },
    },
  ];
  function reply(seq = 1, state = "idle", id = requests().at(-1)!.id) {
    socket().send({
      type: "reply",
      id,
      result: { epoch: "e", seq, reset: true, entities: entities(state, seq) },
    });
    return advance();
  }
  function changed(previous: number, state: string) {
    socket().send({
      type: "event",
      name: "directory.changed",
      data: { epoch: "e", previous, seq: previous + 1, entities: entities(state, previous + 1) },
    });
  }
  const update = (when: "now" | "idle") => setup.invoke("update", "local", when);
  const watch = async () => {
    await setup.invoke("probe", "local", "background");
    await reply();
  };
  return {
    registry,
    activity,
    remote,
    home,
    local,
    install,
    setup,
    socket,
    requests,
    sent,
    reply,
    changed,
    update,
    watch,
    dispose: async () => {
      registry.close();
      await remove();
    },
  };
}
let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  vi.useFakeTimers();
  f = await fixture();
});
afterEach(async () => {
  vi.useRealTimers();
  await f.dispose();
});

test.each(["needs-you", "working", "background"])(
  "share the page subscription and refuse %s even when it arrives before the reply",
  async (state) => {
    const page = f.registry.server.request("directory.subscribe", {}, undefined, "local", 1);
    await f.setup.invoke("probe", "local", "background");
    expect(f.requests()).toHaveLength(1);
    f.changed(1, state);
    await f.reply();
    expect(await page).toMatchObject({ outcome: "result" });
    expect(f.sent).toHaveBeenCalledOnce();
    expect(f.local.directory.activity).toBe("busy");
    expect(await f.update("now")).toMatchObject({
      ok: false,
      message: expect.stringContaining("working"),
    });
    expect(await f.setup.localInstall()).toMatchObject({ ok: false });
    f.changed(2, "done");
    const update = f.update("now");
    await advance();
    expect(f.requests()).toHaveLength(2);
    f.changed(3, state);
    await f.reply(3);
    expect(await update).toMatchObject({ ok: false });
    expect(f.install).not.toHaveBeenCalled();
  },
);
test("even a resumable turn holds the update until it ends", async () => {
  f.socket().end();
  await advance(1000);
  f.socket().hello(undefined, "1.0.0", [sessionsGoOnFeature]);
  await advance();
  await f.watch();
  f.changed(1, "working");
  expect((await f.update("now")).ok).toBe(false);
  const later = f.update("idle");
  await advance(90000);
  expect(f.requests()).toHaveLength(1);
  f.changed(2, "done");
  await advance();
  expect(f.requests()).toHaveLength(2);
  await f.reply(3, "done");
  expect((await later).ok).toBe(true);
  expect(f.install).toHaveBeenCalledOnce();
});

test("an idle wait stays with the original machine and rechecks immediately", async () => {
  await f.watch();
  f.activity.busy = true;
  const update = f.update("idle");
  await advance();
  expect(f.requests()).toHaveLength(1);
  f.registry.choose(entry.id);
  expect(await f.registry.server.request("ping", {}, undefined, "local", 1, 1)).toMatchObject({
    reason: "connection_lost",
  });
  f.changed(1, "background");
  await advance(60000);
  f.activity.busy = false;
  f.changed(2, "done");
  await advance();
  expect(f.requests()).toHaveLength(2);
  f.changed(3, "working");
  await f.reply(3);
  expect(f.install).not.toHaveBeenCalled();
  f.changed(4, "done");
  await advance();
  expect(f.requests()).toHaveLength(3);
  await f.reply(5);
  expect(await update).toMatchObject({ ok: true, message: "Skipped menu entry" });
  expect(f.install).toHaveBeenCalledOnce();
  expect(f.sent).toHaveBeenCalledTimes(4);
  expect(f.registry.machines.chosen()).toBe(entry.id);
});
test("a gap and a dropped connection each require a fresh reading", async () => {
  await f.watch();
  const update = f.update("idle");
  await advance();
  f.changed(2, "idle");
  expect(f.local.directory.activity).toBe("unknown");
  await advance(5000);
  await f.reply(3);
  expect(f.install).not.toHaveBeenCalled();
  f.socket().end();
  expect(f.local.directory.activity).toBe("unknown");
  await advance(90000);
  f.socket().hello(undefined, "1.0.0");
  await advance();
  await f.reply();
  expect(f.requests()).toHaveLength(2);
  expect(f.install).not.toHaveBeenCalled();
  await advance(1);
  await f.reply();
  expect((await update).ok).toBe(true);
});
test.each(["cancel", "quit", "now"])("%s ends the wait", async (why) => {
  await f.watch();
  f.activity.busy = true;
  const update = f.update("idle");
  await advance();
  expect(await f.setup.invoke("rollbackPreview", "local")).toMatchObject({
    ok: false,
    message: expect.stringContaining("already running"),
  });
  if (why === "cancel") expect(await f.setup.invoke("cancelUpdate", "local")).toEqual({ ok: true });
  if (why === "quit") f.registry.close();
  if (why === "now") {
    const now = f.update("now");
    await advance();
    expect(f.requests()).toHaveLength(2);
    await f.reply();
    expect((await now).ok).toBe(true);
  }
  await update;
  await advance(100000);
  expect(f.install).toHaveBeenCalledTimes(why === "now" ? 1 : 0);
});
test.each([true, false])("a local update that ends with ok: %s", async (ok) => {
  await f.watch();
  f.install.mockImplementationOnce(async () => {
    f.socket().send({ type: "bye", reason: "stopping", message: "The server is stopping" });
    f.socket().end();
    return { ok, message: "Done" } as never;
  });
  const update = f.update("now");
  await advance();
  await f.reply();
  expect((await update).ok).toBe(ok);
  await advance(1000);
  f.socket().events.failed({ code: "ECONNREFUSED", message: "" });
  expect(f.local.state).toMatchObject(
    ok ? { state: "connecting", starting: true } : { state: "not-running" },
  );
});
test("a missing directory method never authorizes an update", async () => {
  await f.setup.invoke("probe", "local");
  f.socket().send({
    type: "reply",
    id: f.requests()[0]!.id,
    error: { code: "unknown_method", message: "too old" },
  });
  await advance();
  expect(f.local.directory.activity).toBe("unknown");
  expect((await f.update("now")).ok).toBe(false);
  expect((await f.setup.invoke("update", "local", "now", true)).ok).toBe(false);
  expect(f.install).not.toHaveBeenCalled();
});
test.each([1000, 1001])("hold at most 1000 events before the reply (%i)", async (count) => {
  await f.setup.invoke("probe", "local");
  for (let i = 1; i <= count; i++) f.changed(i, "idle");
  await f.reply();
  expect(f.local.directory.activity).toBe(count === 1000 ? "idle" : "unknown");
});
test("no setup for an instance without a local bundle, no install through the update channel", async () => {
  const setup = new Setup({ registry: f.registry, home: f.home, env: {}, commands: new WeakMap() });
  expect((await setup.localInstall()).ok).toBe(false);
  for (const action of [
    "probe",
    "install",
    "update",
    "rollbackPreview",
    "rollback",
    "enableLinger",
  ])
    expect((await setup.invoke(action, "local")).ok).toBe(false);
  expect((await f.setup.invoke("install", "local")).ok).toBe(false);
  expect((await f.setup.invoke("enableLinger", "local")).ok).toBe(false);
  expect((await f.setup.invoke("rollback", "local")).ok).toBe(false);
  expect((await f.setup.invoke("update", "local", "idle", true)).ok).toBe(false);
  expect((await f.setup.invoke("update", "local", "now", "yes")).ok).toBe(false);
  expect((await f.setup.invoke("probe", entry.id, "person")).ok).toBe(false);
  expect((await f.setup.invoke("update", "not a machine", "now")).ok).toBe(false);
  expect(f.install).not.toHaveBeenCalled();
});

test("Cancel still stops the update while the final directory check is outstanding", async () => {
  await f.watch();
  const update = f.update("idle");
  await advance();
  expect(f.requests()).toHaveLength(2);
  expect(await f.setup.invoke("cancelUpdate", "local")).toEqual({ ok: true });
  expect(await update).toEqual({ ok: true, report: expect.anything() });
  await f.reply();
  expect(f.install).not.toHaveBeenCalled();
});
test("a page joining after a held event gets a new snapshot on the same connection", async () => {
  await f.setup.invoke("probe", "local");
  f.changed(1, "working");
  const page = f.registry.server.request("directory.subscribe", {}, undefined, "local", 1);
  expect(f.requests()).toHaveLength(1);
  await f.reply();
  expect(f.requests()).toHaveLength(2);
  await f.reply(2, "working");
  expect(await page).toMatchObject({ outcome: "result", result: { seq: 2 } });
  expect(f.local.directory.activity).toBe("busy");
});

async function remoteSetup(windows = false, stopped: boolean | "unavailable" = false) {
  let listener: Server;
  const platform = platformFor(windows ? "win32" : "linux", {
    file: () => true,
    listen: async (server) => {
      listener = server;
    },
  });
  const prompts = new AskpassServer();
  if (windows) {
    expect(await prompts.listen("", "", "C:/app/helper.exe", platform)).toBe(true);
    prompts.attach({ show: vi.fn(), open: vi.fn() });
  }
  const remote = f.remote[0]!;
  if (stopped === "unavailable")
    remote.events.failed({ message: "Gone", outcome: { state: "unavailable", message: "Gone" } });
  else if (stopped) remote.events.failed({ message: "", outcome: { state: "not-running" } });
  else remote.hello(undefined, "1.0.0");
  await advance();
  const { spawn, spawned } = fakeSpawn();
  const target = f.registry.target(entry.id)!;
  const deps = {
    platform,
    prompts,
    entry: () => entry,
    env: { PATH: "/fixture" },
    openssh: async () => ({
      ok: true as const,
      ...(windows ? { program: "C:/native/ssh.exe" } : {}),
    }),
    control: () => ({ ok: true as const, path: windows ? undefined : f.home + "/example.ctl" }),
    log: vi.fn(),
    hint: async () => undefined,
    spawn,
  };
  const open = sshCarrier(deps);
  open({ connected: vi.fn(), data: vi.fn(), closed: vi.fn(), failed: vi.fn() });
  await advance();
  spawned[0]!.child.out("WHALESHARK-ATTACH 1 ok\n");
  const version = "2.0.0";
  const file = { size: 1, sha256: "a".repeat(64) };
  const setup = new Setup({
    registry: f.registry,
    home: f.home,
    env: {},
    commands: new WeakMap([[target.connection, open.setup]]),
    release: {
      version,
      files: {
        "linux-x64": { ...file, name: serverReleaseFileName(version, "x64") },
        "linux-arm64": { ...file, name: serverReleaseFileName(version, "arm64") },
      },
    },
  });
  async function finish(text: string, code = 0) {
    const child = spawned.at(-1)!.child;
    child.out("WHALESHARK-SETUP\n" + text);
    child.end(code);
    await advance();
  }
  function reply(seq = 1) {
    remote.send({
      type: "reply",
      id: remote.requests().at(-1)!.id,
      result: { epoch: "e", seq, reset: true, entities: [] },
    });
    return advance();
  }
  const facts =
    "os=Linux\narch=x86_64\nlibc=glibc 2.28\nsystemd=yes\nlinger=yes\nfetch=curl\npackages=apt\ntools=sha256sum tar gzip\nfree=900000\ncurrent=1.0.0\nservice=yes\nupdate=none\nresult=none\n";
  const probe = setup.invoke("probe", entry.id, "background");
  await advance();
  if (!stopped) await reply();
  await finish(facts);
  expect((await probe).ok).toBe(true);
  const change = (seq: number, state: string) =>
    remote.send({
      type: "event",
      name: "directory.changed",
      data: {
        epoch: "e",
        previous: seq - 1,
        seq,
        entities: [
          {
            kind: "session",
            id: "s",
            seq,
            data: {
              agent: "fake",
              project: "p",
              title: "s",
              state,
              created: 1,
              lastActivity: 1,
            },
          },
        ],
      },
    });
  return {
    setup,
    spawned,
    remote,
    change,
    reply,
    finish,
    facts,
    deps,
    prompts,
    listener: listener!,
  };
}
test.each(["idle", "busy", "lost"] as const)(
  "the live setup client stages for the unchosen directory and handles %s",
  async (kind) => {
    const { setup, spawned, remote, change, reply, finish, facts } = await remoteSetup();
    f.registry.machines.choose("local");
    const update = setup.invoke("update", entry.id, kind === "idle" ? "idle" : "now");
    await advance();
    await finish(facts);
    const stage = spawned.at(-1)!.child.written[0]!.toString();
    expect(stage).toContain("STEP download");
    expect(setup.updating(entry.id)).toBe("preparing");
    if (kind === "busy") change(2, "working");
    await finish("STEP download\nSTAGED /hostile-path\n", kind === "lost" ? 255 : 0);
    if (kind !== "lost") {
      if (kind === "busy") {
        expect(setup.updating(entry.id)).toBe("waiting");
        expect(spawned.at(-1)!.child.written[0]!.toString()).toBe(stage);
        change(3, "done");
      }
      await advance();
      expect(remote.requests()).toHaveLength(1);
      expect(spawned.at(-1)!.child.written[0]!.toString()).toContain("current=none");
      await finish(facts);
      expect(remote.requests()).toHaveLength(2);
      await reply(kind === "busy" ? 3 : 1);
      expect(setup.updating(entry.id)).toBe("installing");
      const install = spawned.at(-1)!;
      expect(install.args).toContain("ControlMaster=no");
      expect(install.args).toContain("BatchMode=yes");
      expect(install.options.env?.SSH_ASKPASS).toBeUndefined();
      const script = install.child.written[0]!.toString();
      expect(script).toContain("STEP install");
      expect(script).not.toContain("hostile-path");
      expect(script).toContain(stage.match(/run='[a-f0-9]{12}'/)![0]);
      remote.send({ type: "bye", reason: "stopping", message: "The server is stopping" });
      remote.end();
      await advance();
      expect(f.registry.target(entry.id)!.connection.state).toMatchObject({
        state: "connecting",
        starting: true,
      });
      await finish("STEP install\nSTEP cleanup\n");
      expect(setup.updating(entry.id)).toBe("restarting");
      f.remote.at(-1)!.events.failed({ message: "", outcome: { state: "not-running" } });
      expect(f.registry.target(entry.id)!.connection.state).toMatchObject({
        state: "connecting",
        starting: true,
      });
      await finish(facts.replace("1.0.0", "2.0.0"));
      expect(await update).toMatchObject({ ok: true, report: { current: "2.0.0" } });
    } else {
      await finish(facts);
      expect(await update).toMatchObject({
        ok: false,
        message: expect.stringContaining("Nothing was installed"),
      });
      expect(spawned.some((c) => c.child.written[0]?.toString().includes("STEP install"))).toBe(
        false,
      );
    }
    expect(f.requests()).toHaveLength(0);
    expect(f.registry.machines.chosen()).toBe("local");
    spawned[0]!.child.end(0);
  },
);
test("a waiting update blocks rollback", async () => {
  const { setup, finish, facts, spawned } = await remoteSetup();
  const probe = setup.invoke("probe", entry.id);
  await advance();
  await finish(facts.replace("update=none", "update=0123456789ab itself wait 2.0.0"));
  expect((await probe).ok).toBe(true);
  const preview = setup.invoke("rollbackPreview", entry.id);
  await advance();
  expect(spawned.at(-1)!.child.written[0]!.toString()).not.toContain("rollback --dry-run");
  expect((await preview).message).toContain("Cancel");
  spawned[0]!.child.end(0);
});

test("a clone holds the rollback plan until the next confirmation", async () => {
  const { setup, spawned, reply, finish, facts } = await remoteSetup();
  const plan = { from: "1.0.0", to: "0.9.0", restoresBackupFrom: null };
  const preview = setup.invoke("rollbackPreview", entry.id);
  await advance();
  await finish(JSON.stringify(plan));
  expect((await preview).ok).toBe(true);
  async function confirm() {
    const result = setup.invoke("rollback", entry.id);
    await advance();
    await finish(JSON.stringify(plan));
    await reply();
    return { result };
  }
  f.activity.busy = true;
  const first = await confirm();
  expect(spawned.at(-1)!.child.written[0]!.toString()).not.toContain("rollback --json");
  expect(await first.result).toMatchObject({
    preview: plan,
    message: expect.stringContaining("Other work"),
  });
  f.activity.busy = false;
  const next = await confirm();
  expect(spawned.at(-1)!.child.written[0]!.toString()).toContain("rollback --json");
  await finish(JSON.stringify({ ...plan, restoredBackup: null, keptDatabase: null }));
  await finish(facts);
  expect((await next.result).ok).toBe(true);
  spawned[0]!.child.end(0);
});

test("a rollback rechecks the target, reports an interrupted change and probes without replay", async () => {
  const { setup, spawned, remote, reply, finish, facts } = await remoteSetup();
  const preview = setup.invoke("rollbackPreview", entry.id);
  await advance();
  await finish(JSON.stringify({ from: "1.0.0", to: "0.9.0", restoresBackupFrom: null }));
  expect((await preview).ok).toBe(true);
  const rollback = setup.invoke("rollback", entry.id);
  await advance();
  await finish(JSON.stringify({ from: "1.0.0", to: "0.9.0", restoresBackupFrom: null }));
  expect(remote.requests()).toHaveLength(2);
  await reply();
  expect(spawned.at(-1)!.child.written[0]!.toString()).toContain("rollback --json");
  await finish("", 255);
  await finish(facts);
  expect(await rollback).toMatchObject({
    ok: false,
    report: { current: "1.0.0" },
    message: expect.stringContaining("may or may not be done"),
  });
  expect((await setup.invoke("rollback", entry.id)).ok).toBe(false);
  expect(
    spawned.filter((c) => c.child.written[0]?.toString().includes("rollback --json")),
  ).toHaveLength(1);
  spawned[0]!.child.end(0);
});

test.each(["held gap", "jump", "brief work"])(
  "a fresh snapshot covering a %s requires a second check",
  async (kind) => {
    await f.watch();
    const update = f.update("idle");
    await advance();
    if (kind === "brief work") f.changed(1, "working");
    if (kind !== "jump") f.changed(2, "done");
    await f.reply(3);
    expect(f.install).not.toHaveBeenCalled();
    await advance();
    expect(f.requests()).toHaveLength(3);
    await f.reply(3);
    expect((await update).ok).toBe(true);
  },
);
test("a stale page reply cannot clear known work", async () => {
  await f.watch();
  f.changed(1, "working");
  const page = f.registry.server.request("directory.subscribe", {}, undefined, "local", 1);
  await f.reply(1);
  expect(f.local.directory.activity).toBe("busy");
  expect((await page).outcome).not.toBe("result");
  expect((await f.update("now")).ok).toBe(false);
  expect(f.install).not.toHaveBeenCalled();
});
test.each(["2.0.0", "3.0.0"])(
  "a wait ends without installing after reconnect to %s",
  async (version) => {
    await f.watch();
    const update = f.update("idle");
    await advance();
    f.socket().end();
    await advance(10000);
    f.socket().hello(undefined, version);
    await advance();
    await f.reply();
    await advance();
    if (f.requests().length > 1) await f.reply();
    expect(f.install).not.toHaveBeenCalled();
    expect(await update).toEqual({ ok: true, report: expect.anything() });
  },
);
test.each(
  ["cancel", "working", "brief work"].flatMap((kind) =>
    [true, false].map((windows) => ({ kind, windows })),
  ),
)(
  "$kind at the SSH gate before scheduled install with windows=$windows",
  async ({ kind, windows }) => {
    const { setup, spawned, change, reply, finish, facts, deps } = await remoteSetup(windows);
    const progress = vi.fn();
    setup.progress = progress;
    const update = setup.invoke("update", entry.id, "idle");
    await advance();
    await finish(facts);
    await finish("STAGED /temporary\n");
    await advance();
    expect(spawned.at(-1)!.child.written[0]!.toString()).toContain("current=none");
    await finish(facts);
    let release!: () => void;
    const gate = new Promise<{ ok: true }>((resolve) => {
      release = () => resolve({ ok: true, ...(windows ? { program: "C:/native/ssh.exe" } : {}) });
    });
    const openssh = vi.fn(() => gate);
    deps.openssh = openssh;
    const count = spawned.length;
    await reply();
    expect(progress.mock.lastCall?.[0].waiting).toBe(true);
    if (kind === "cancel") {
      expect(await setup.invoke("cancelUpdate", entry.id)).toEqual({ ok: true });
    } else {
      change(2, "working");
      if (kind === "brief work") change(3, "done");
    }
    expect(openssh).toHaveBeenCalledOnce();
    release();
    await advance();
    if (kind === "brief work") {
      expect(spawned).toHaveLength(count + 1);
      expect(spawned.at(-1)!.child.written[0]!.toString()).toContain("current=none");
    } else expect(spawned).toHaveLength(count);
    expect(
      spawned
        .slice(count)
        .some(({ child }) => child.written[0]?.toString().includes("STEP install")),
    ).toBe(false);
    if (kind !== "cancel") {
      expect(progress.mock.lastCall?.[0].waiting).toBe(true);
      expect(await setup.invoke("cancelUpdate", entry.id)).toEqual({ ok: true });
    }
    expect(await update).toEqual({ ok: true, report: expect.anything() });
    spawned[0]!.child.end(0);
  },
);
test.each(["reconnect", "installed", "backup"])(
  "a new rollback plan after %s needs a new confirmation",
  async (kind) => {
    const { setup, spawned, remote, finish } = await remoteSetup();
    const preview = setup.invoke("rollbackPreview", entry.id);
    await advance();
    const first = { from: "1.0.0", to: "0.9.0", restoresBackupFrom: null };
    await finish(JSON.stringify(first));
    expect((await preview).ok).toBe(true);
    if (kind === "reconnect") {
      remote.end();
      await advance(10000);
      const next = f.remote.at(-1)!;
      next.hello(undefined, "1.0.0");
      await advance();
      next.send({
        type: "reply",
        id: next.requests()[0]!.id,
        result: { epoch: "next", seq: 1, reset: true, entities: [] },
      });
      await advance();
    }
    const run = setup.invoke("rollback", entry.id);
    await advance();
    const last = spawned.at(-1)!.child;
    expect(last.exitCode).toBeNull();
    expect(last.written[0]!.toString()).toContain("rollback --dry-run --json");
    const changed =
      kind === "reconnect"
        ? first
        : {
            ...first,
            ...(kind === "installed" ? { from: "2.0.0", to: "1.0.0" } : {}),
            restoresBackupFrom: "20260301T000000Z",
          };
    await finish(JSON.stringify(changed));
    expect(await run).toMatchObject({ preview: changed });
    expect(spawned.some((c) => c.child.written[0]?.toString().includes("rollback --json"))).toBe(
      false,
    );
    spawned[0]!.child.end(0);
  },
);
test("a new page joins and cancels the original job", async () => {
  await f.watch();
  const original = f.update("idle");
  await advance();
  expect(f.setup.updating("local")).toBe("waiting");
  const resumed = f.setup.invoke("resume", "local");
  await f.setup.invoke("cancelUpdate", "local");
  expect(await resumed).toEqual(await original);
  expect(f.setup.updating("local")).toBeUndefined();
  expect(f.install).not.toHaveBeenCalled();
});
test("a staged update also reads the installed version on the live link before launch", async () => {
  const { setup, spawned, finish, facts } = await remoteSetup();
  const task = setup.invoke("update", entry.id, "idle");
  await advance();
  await finish(facts);
  await finish("STAGED /temporary\n");
  await advance();
  expect(spawned.at(-1)!.args).toContain("BatchMode=yes");
  expect(spawned.at(-1)!.args).toContain("ControlMaster=no");
  await finish(facts.replace("1.0.0", "2.0.0+other"));
  const done = await task;
  expect(done).toMatchObject({ ok: true, report: { current: "2.0.0+other" } });
  expect(done).not.toHaveProperty("message");
  expect(spawned.some((c) => c.child.written[0]?.toString().includes("STEP install"))).toBe(false);
  spawned[0]!.child.end(0);
});
test("repeated snapshots behind the last observed change cannot authorize an update", async () => {
  await f.watch();
  f.changed(1, "working");
  f.changed(3, "done");
  for (const seq of [1, 2, 3]) {
    await advance(5000);
    await f.reply(seq);
    expect(f.local.directory.activity).toBe("unknown");
    expect((await f.update("now")).ok).toBe(false);
  }
  await advance(5000);
  await f.reply(4);
  expect(f.local.directory.activity).toBe("idle");
});

test.each(["elapsed", "wake", "fresh"] as const)("Windows update sign-in for %s", async (mode) => {
  const { setup, spawned, reply, finish, facts, prompts } = await remoteSetup(true);
  const fresh = mode === "fresh";
  f.activity.busy = mode === "wake";
  const task = setup.invoke("update", entry.id, fresh ? "now" : "idle");
  await advance();
  const last = () => spawned.at(-1)!;
  const check = (person: boolean) => {
    const { command, args, options } = last();
    expect(command).toBe("C:/native/ssh.exe");
    expect(args).toContain("ControlPath=none");
    expect(args).not.toContain("ProxyCommand=false");
    expect(args).toContain(person ? "BatchMode=no" : "BatchMode=yes");
    expect(options.env?.SSH_ASKPASS_REQUIRE).toBe(person ? "force" : "never");
    expect(!!options.env?.WHALESHARK_ASKPASS_TOKEN).toBe(person);
  };
  check(true);
  await finish(facts);
  check(true);
  await finish("STAGED /temporary\n");
  if (!fresh) {
    const wake = mode === "wake" ? setup.invoke("update", entry.id, "now") : undefined;
    await advance();
    check(false);
    if (mode === "wake") {
      last().child.err("Permission denied");
      last().child.end(255);
      await advance();
      expect(await wake).toEqual(await task);
      expect(spawned).toHaveLength(5);
      expect(spawned.some((c) => c.child.written[0]?.toString().includes("STEP install"))).toBe(
        false,
      );
    } else await finish(facts);
  }
  if (mode !== "wake") {
    await reply();
    check(fresh);
    expect(last().child.written[0]!.toString()).toContain("STEP install");
    if (fresh) await finish("STEP install\n");
    else {
      last().child.err("Permission denied");
      last().child.end(255);
      await advance();
    }
    check(false);
    await finish(facts);
    expect(
      spawned.filter((c) => c.child.written[0]?.toString().includes("STEP install")),
    ).toHaveLength(1);
  }
  if (fresh) expect(await task).toMatchObject({ ok: true });
  else
    expect(await task).toMatchObject({
      ok: false,
      message:
        mode === "wake"
          ? "The check was cut off before it finished. SSH needs you to sign in or check the host key."
          : expect.stringMatching(/cut off.*Check again/),
    });
  expect(f.registry.target(entry.id)?.connection.state.state).toBe("connected");
  expect(spawned[0]!.child.signals).toEqual([]);
  spawned[0]!.child.end(0);
  prompts.close();
});

test("disconnect dismisses a Windows setup question and ends its process before another probe", async () => {
  const { setup, spawned, prompts, listener, finish, facts } = await remoteSetup(true);
  const page = { show: vi.fn<(prompt: Prompt | null) => void>(), open: vi.fn() };
  prompts.attach(page);
  const probe = setup.invoke("probe", entry.id);
  await advance();
  const { child, options } = spawned.at(-1)!;
  const answer = ask(options.env!, ["Password:"], "win32", () => {
    const [client, peer] = duplexPair();
    listener.emit("connection", peer);
    return client;
  });
  await advance();
  const shown = page.show.mock.calls.at(-1)![0]!;
  expect(shown.kind).toBe("password");
  const old = f.registry.target(entry.id)!.signInSignal;
  f.registry.machines.disconnect(entry.id);
  prompts.respond(page, "answer", entry.id, shown.id, "late");
  expect((await answer) === undefined).toBe(true);
  expect(page.show).toHaveBeenLastCalledWith(null);
  expect(child.signals).toEqual(["SIGKILL"]);
  expect(await probe).toMatchObject({ ok: false, message: "Setup was cancelled." });
  expect(old.aborted).toBe(true);
  expect(f.registry.target(entry.id)!.signInSignal.aborted).toBe(false);
  f.registry.machines.connect(entry.id);
  const again = setup.invoke("probe", entry.id);
  await advance();
  await finish(facts);
  expect((await again).ok).toBe(true);
  spawned[0]!.child.end(0);
  prompts.close();
});

test.each(["2.0.0", "1.0.0"])("install restores the missing service over %s", async (current) => {
  const { setup, spawned, finish, facts } = await remoteSetup(false, true);
  const installed = facts.replace("1.0.0", "2.0.0");
  expect(f.registry.target(entry.id)!.connection.state.state).toBe("not-running");
  const task = setup.invoke("install", entry.id);
  await advance();
  await finish(facts.replace("1.0.0", current).replace("service=yes", "service=no"));
  expect(spawned.at(-1)!.child.written[0]!.toString().includes("STEP download")).toBe(true);
  await finish("STAGED /temporary\n");
  expect(spawned.at(-1)!.child.written[0]!.toString()).toContain(
    "is-active whaleshark-server.service",
  );
  await finish("STEP install\n");
  await finish(installed);
  expect(await task).toMatchObject({ ok: true, report: { system: { service: true } } });
});

test.each(["dismiss", "absent"])("a new page can recover confirmation until %s", async (clear) => {
  const { setup, spawned, finish, facts } = await remoteSetup(false, true);
  const task = setup.invoke("install", entry.id, "replace");
  await advance();
  await finish(facts.replace("current=1.0.0", "current=none"));
  const download = spawned.at(-1)!.child;
  download.out("WHALESHARK-SETUP\nSTEP download\n");
  await advance();
  const jobs = setup.jobs();
  download.end(1);
  await advance();
  await finish(facts);
  expect((await task).ok).toBe(false);
  expect(jobs).toMatchObject([{ step: "download", installing: true, replace: true }]);
  expect(setup.jobs()).toMatchObject([{ replace: true }]);
  if (clear === "dismiss") expect((await setup.invoke("dismissInstall", entry.id)).ok).toBe(true);
  else {
    const probe = setup.invoke("probe", entry.id, "background");
    await advance();
    await finish(facts.replace("service=yes", "service=no"));
    expect((await probe).ok).toBe(true);
  }
  expect(setup.jobs()).toEqual([]);
});

test.each([true, "unavailable"] as const)(
  "retry finishes a confirmed replacement after enable fails with stopped=%s",
  async (stopped) => {
    const { setup, spawned, finish, facts } = await remoteSetup(false, stopped);
    const installed = facts.replace("1.0.0", "2.0.0");
    const first = setup.invoke("install", entry.id, "replace");
    await advance();
    await finish(
      stopped === true
        ? facts.replace("current=1.0.0", "current=none")
        : installed + "incomplete=yes\n",
    );
    await finish("STAGED /temporary\n");
    await finish("STEP install\n", 5);
    await finish(installed);
    expect(await first).toMatchObject({
      ok: false,
      report: { current: "2.0.0", system: { service: true } },
    });
    if (stopped === true) {
      expect(setup.jobs()).toMatchObject([{ machine: entry.id, installing: true, replace: true }]);
      expect(await setup.invoke("resume", entry.id)).toEqual(await first);
    }
    const retry = setup.invoke("install", entry.id, "replace");
    await advance();
    await finish(installed);
    expect(spawned.at(-1)!.child.written[0]!.toString().includes("STEP download")).toBe(true);
    await finish("STAGED /temporary\n");
    expect(spawned.at(-1)!.child.written[0]!.toString()).toContain(
      "is-active whaleshark-server.service",
    );
    await finish("STEP install\n");
    await finish(installed);
    expect((await retry).ok).toBe(true);
    expect(setup.jobs()).toEqual([]);
  },
);

test.each(["probe", "install"] as const)(
  "a finished %s releases its sign-in listener",
  async (action) => {
    const { setup, spawned, finish, facts } = await remoteSetup();
    const signal = f.registry.target(entry.id)!.signInSignal;
    const before = getEventListeners(signal, "abort").length;
    const job = setup.invoke(action, entry.id);
    await advance();
    await finish(facts);
    await job;
    expect(getEventListeners(signal, "abort")).toHaveLength(before);
    spawned[0]!.child.end(0);
  },
);
