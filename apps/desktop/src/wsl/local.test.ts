import { serverReleaseFileName, type ServerRelease } from "@whaleshark/server-release";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { methodExamples, terminalsCreateResultSchema } from "@whaleshark/protocol";
import { FakeSocket } from "../fake-socket";
import * as carrier from "../ssh/carrier";
import type { OpenCarrier } from "../server-connection";
import { platformFor } from "../platform";
import { killRunningSsh } from "../ssh/carrier";
import { MachineRegistry } from "../ssh/machines";
import { MachineStore } from "../ssh/store";
import { fastBackoff, temporaryFolder } from "../ssh/test-support";
import { Setup } from "../setup/actions";
import { ChoiceStore } from "./choice";
import type { ReadFree } from "./drive";
import { attachScript } from "./scripts";
import { LinuxHere } from "./local";
import { ids, registry as systems, standInWindows } from "./test-support";

const file = { size: 1, sha256: "a".repeat(64) };
const release: ServerRelease = {
  version: "2.0.0",
  files: {
    "linux-x64": { ...file, name: serverReleaseFileName("2.0.0", "x64") },
    "linux-arm64": { ...file, name: serverReleaseFileName("2.0.0", "arm64") },
  },
};

let root: string;
let remove: () => Promise<void>;
let closing: (() => void)[] = [];
beforeEach(async () => {
  ({ path: root, remove } = await temporaryFolder());
});
afterEach(async () => {
  for (const close of closing) close();
  closing = [];
  killRunningSsh();
  await remove();
});

const both = systems(ids.ubuntu, [
  { id: ids.ubuntu, name: "Ubuntu" },
  { id: ids.debian, name: "Debian & more" },
]);

function fixture(readFree?: ReadFree, stayAwake?: () => () => void) {
  const windows = standInWindows(root);
  const linux = new LinuxHere({
    platform: platformFor("win32"),
    env: { SystemRoot: "C:\\Windows" },
    folder: root,
    app: { name: "test", version: "1.0.0" },
    log: () => {},
    spawn: windows.spawn,
    backoff: fastBackoff,
    readFree,
    stayAwake,
  });
  const machines = new MachineRegistry({
    local: linux.connection,
    store: new MachineStore(root),
    gate: { refresh: async () => ({ ok: true }) },
    connect: () => {
      throw new Error("unexpected connection");
    },
    describe: async () => ({ error: "unused" }),
  });
  const setup = new Setup({
    home: root,
    env: {},
    registry: machines,
    commands: { get: () => linux.commands },
    linux,
    release,
  });
  closing.push(
    () => machines.close(),
    () => linux.close(),
  );
  const state = (expected: object) =>
    vi.waitFor(() => expect(linux.connection.state).toMatchObject(expected), 5_000);
  const started = (script: string) =>
    windows.calls.filter((call) => call.at(-1) === script).map((call) => call[2]);
  return { ...windows, windows, linux, machines, setup, state, started };
}

/** A program that answers `attach` as a server would, up to its status line. */
function installServer() {
  const folder = join(root, ".local/share/whaleshark/server/current");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "node"),
    `#!/bin/sh\ncase "$2" in attach) echo "WHALESHARK-ATTACH 1 not-running" ;; esac\n`,
  );
  chmodSync(join(folder, "node"), 0o755);
}

const { terminal: job } = terminalsCreateResultSchema.parse(
  methodExamples["terminals.create"].result[3],
);

async function sleepFixture(initial: "running" | "removed" | "older" | "empty" = "empty") {
  let socket!: FakeSocket;
  const open: OpenCarrier = (events) => {
    socket = new FakeSocket(events);
    return {
      write: (bytes) => socket.write(bytes),
      unsentBytes: () => 0,
      close: () => socket.end(),
    };
  };
  const mock = vi
    .spyOn(carrier, "carrierFor")
    .mockReturnValue(Object.assign(open, { setup: vi.fn(), forgetSignIn: vi.fn() }));
  const sleep = vi.fn();
  const wake = vi.fn(() => sleep);
  const { linux, machines } = fixture(undefined, wake);
  mock.mockRestore();
  machines.start();
  socket.hello();
  await vi.waitFor(() =>
    expect(socket.requests().some((r) => r.method === "directory.subscribe")).toBe(true),
  );
  let seq = 1;
  const entity = (state: string, background: object[] = []) => ({
    kind: "session",
    id: "s",
    seq,
    data: {
      state,
      background,
      project: "p",
      agent: "fake",
      title: "",
      created: 1,
      lastActivity: 1,
    },
  });
  expect(socket.requests().filter((r) => r.method === "terminals.list")).toHaveLength(1);
  for (const { id, method, params } of socket.requests()) {
    if (method === "terminals.list") {
      expect(params).toEqual({ watch: true });
      if (initial === "older") {
        socket.send({ type: "reply", id, error: { code: "unknown_method", message: "too old" } });
        continue;
      }
      if (initial === "removed")
        socket.send({ type: "event", name: "terminals.removed", data: { terminal: job.id } });
    }
    const result =
      method === "directory.subscribe"
        ? { epoch: "e", seq, reset: true, entities: [entity("working")] }
        : { terminals: initial === "empty" ? [] : [job] };
    socket.send({ type: "reply", id, result });
  }
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  const change = (state: string, background: object[] = []) => {
    const previous = seq++;
    socket.send({
      type: "event",
      name: "directory.changed",
      data: { epoch: "e", seq, previous, entities: [entity(state, background)] },
    });
  };
  return { socket, change, wake, sleep, directory: linux.connection.directory };
}

test("Windows can sleep during approval unless a background command still runs", async () => {
  const { change, wake, sleep, directory } = await sleepFixture("older");
  change("needs-you");
  expect(directory.activity).toBe("busy");
  expect(sleep).toHaveBeenCalledOnce();
  change("needs-you", [{ id: "b", kind: "command", text: "build", since: 1, canStop: true }]);
  expect(wake).toHaveBeenCalledTimes(2);
  change("needs-you");
  expect(sleep).toHaveBeenCalledTimes(2);
});

test("a named terminal job keeps Windows awake after the turn until it closes", async () => {
  const { socket, change, sleep } = await sleepFixture();
  socket.send({ type: "event", name: "terminals.changed", data: { terminal: job } });
  change("done");
  expect(sleep).not.toHaveBeenCalled();
  socket.send({ type: "event", name: "terminals.removed", data: { terminal: job.id } });
  expect(sleep).toHaveBeenCalledOnce();
});

test("Windows stays awake for an existing job until it exits", async () => {
  const { socket, change, sleep } = await sleepFixture("running");
  change("done");
  expect(sleep).not.toHaveBeenCalled();
  socket.send({
    type: "event",
    name: "terminals.changed",
    data: { terminal: { ...job, state: "exited", exit: { code: 0, signal: null } } },
  });
  expect(sleep).toHaveBeenCalledOnce();
});

test("a job removed during the first listing does not keep Windows awake", async () => {
  const { change, sleep } = await sleepFixture("removed");
  change("done");
  expect(sleep).toHaveBeenCalledOnce();
});

test("can retry when the temporary folder becomes available", async () => {
  const { machines, state } = fixture();
  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, join(root, "missing"));
  try {
    machines.start();
    await state({ state: "unavailable" });
  } finally {
    vi.unstubAllEnvs();
  }
  await machines.retry("local");
  await state({ state: "not-installed", reason: "no-linux" });
});

test("says when Windows has no Linux system", async () => {
  const { machines, state, linux } = fixture();
  machines.start();
  await state({ state: "not-installed", reason: "no-linux" });
  expect(linux.state).toEqual({ systems: [], chosen: null });
});

test("suggests the system Windows starts, and does not start Linux again unasked", async () => {
  const { windows, machines, state, linux, started } = fixture();
  windows.state.registry = both;
  machines.start();
  await state({ state: "not-installed", reason: "missing" });
  expect(linux.state).toEqual({
    systems: [
      { id: ids.ubuntu, name: "Ubuntu" },
      { id: ids.debian, name: "Debian & more" },
    ],
    chosen: ids.ubuntu,
  });
  expect(started(attachScript)).toEqual(["Ubuntu"]);
  await machines.retry("local", "background");
  await vi.waitFor(() => expect(linux.connection.attempting).toBe(false));
  await state({ state: "not-installed", reason: "missing" });
  expect(started(attachScript)).toEqual(["Ubuntu"]);
  installServer();
  await machines.retry("local");
  await state({ state: "not-running" });
});

test("keeps the choice of another system, also after it is renamed", async () => {
  const { windows, machines, state, linux, started } = fixture();
  windows.state.registry = both;
  machines.start();
  await state({ state: "not-installed" });
  expect(linux.choose("{no}")).toBe(false);
  expect(linux.choose(ids.debian)).toBe(true);
  const route = machines.target("local")!.route;
  machines.changeLocal();
  expect(machines.target("local")!.route).toBeGreaterThan(route);
  await state({ state: "not-installed" });
  expect(started(attachScript).at(-1)).toBe("Debian & more");
  linux.close();
  rmSync(join(root, "bin"), { recursive: true });
  rmSync(join(root, "systemd"), { recursive: true });
  const again = fixture();
  again.windows.state.registry = both.replace("Debian & more", "New name");
  again.machines.start();
  await again.state({ state: "not-installed" });
  expect(again.started(attachScript)).toEqual(["New name"]);
});

test("trying again uses the remaining system after the selected one was removed", async () => {
  const { windows, machines, state, linux, started } = fixture();
  windows.state.registry = both;
  machines.start();
  await state({ state: "not-installed", reason: "missing" });
  windows.state.registry = systems(ids.debian, [{ id: ids.debian, name: "Debian" }]);
  await machines.retry("local");
  await vi.waitFor(() => expect(linux.connection.attempting).toBe(false));
  expect(linux.connection.state).toMatchObject({ state: "not-installed", reason: "missing" });
  expect(started(attachScript)).toEqual(["Ubuntu", "Debian"]);
});

test("checks for Linux again when the confirmed system disappeared", async () => {
  const { windows, machines, state, linux, setup, calls } = fixture();
  windows.state.registry = systems(ids.ubuntu, [{ id: ids.ubuntu, name: "Ubuntu" }]);
  rmSync(windows.systemd, { recursive: true });
  machines.start();
  await state({ state: "not-installed", reason: "no-systemd" });
  windows.state.registry = undefined;
  expect(await setup.invoke("enableSystemd", "local", ids.ubuntu)).toMatchObject({ ok: false });
  await vi.waitFor(() => expect(linux.connection.attempting).toBe(false));
  expect(linux.connection.state).toMatchObject({ state: "not-installed", reason: "no-linux" });
  expect(calls.filter((call) => call[0] === "wsl.exe")).toHaveLength(1);
});

test("clears the systemd warning before announcing a replacement system", async () => {
  const { windows, machines, state, linux, setup, calls } = fixture();
  windows.state.registry = both;
  rmSync(windows.systemd, { recursive: true });
  machines.start();
  await state({ state: "not-installed", reason: "no-systemd" });
  const published: string[] = [];
  linux.onChange(({ chosen }) => {
    if (chosen === ids.debian) published.push(linux.connection.state.state);
  });
  windows.state.registry = systems(ids.debian, [{ id: ids.debian, name: "Debian" }]);
  mkdirSync(windows.systemd);
  windows.command("sh", "cat >/dev/null; echo WHALESHARK-SETUP");
  expect(await setup.invoke("enableSystemd", "local", ids.ubuntu)).toMatchObject({ ok: false });
  const reply = await setup.invoke("enableSystemd", "local", ids.debian);
  await state({ state: "not-installed", reason: "missing" });
  expect.soft(published).toEqual(["connecting"]);
  expect.soft(reply.ok).toBe(false);
  expect(calls.filter((call) => call.includes("root") || call.includes("--terminate"))).toEqual([]);
});

test("drops a queued confirmation when a retry finds systemd running", async () => {
  const { windows, machines, state, setup, calls } = fixture();
  windows.state.registry = both;
  rmSync(windows.systemd, { recursive: true });
  machines.start();
  await state({ state: "not-installed", reason: "no-systemd" });
  mkdirSync(windows.systemd);
  windows.command("sh", "cat >/dev/null; echo WHALESHARK-SETUP");
  await machines.retry("local");
  const reply = await setup.invoke("enableSystemd", "local", ids.ubuntu);
  expect(reply).toMatchObject({ ok: false, message: "The server state changed. Check again." });
  expect(calls.some((call) => call.includes("root"))).toBe(false);
});

test("asks to turn on systemd, then restarts only the chosen system", async () => {
  const { windows, machines, state, setup, calls } = fixture();
  windows.state.registry = both;
  rmSync(windows.systemd, { recursive: true });
  machines.start();
  await state({ state: "not-installed", reason: "no-systemd" });
  const terminated = () => calls.filter((call) => call.includes("--terminate"));
  expect(terminated()).toEqual([]);
  // The stand-in's administrator is this test's own user, who cannot write `/etc`.
  const spawn = windows.command;
  spawn("mktemp", "exit 1");
  expect(await setup.invoke("enableSystemd", "local", ids.ubuntu)).toMatchObject({ ok: false });
  expect(terminated()).toEqual([]);
  expect(calls.some((call) => call.includes("root"))).toBe(true);
});

test("turns on systemd in the system shown even if the Windows default changes", async () => {
  const { windows, machines, state, setup, calls } = fixture();
  windows.state.registry = both;
  rmSync(windows.systemd, { recursive: true });
  machines.start();
  await state({ state: "not-installed", reason: "no-systemd" });
  windows.command("sh", "cat >/dev/null; echo WHALESHARK-SETUP");
  expect(await setup.invoke("enableSystemd", "local", ids.debian)).toMatchObject({ ok: false });
  windows.state.registry = both.replace(ids.ubuntu, ids.debian);
  mkdirSync(windows.systemd);
  expect(await setup.invoke("enableSystemd", "local", ids.ubuntu)).toMatchObject({ ok: true });
  await state({ state: "not-installed", reason: "missing" });
  expect(calls.filter((call) => call[0] === "wsl.exe").map((call) => call.slice(1, 3))).toEqual([
    ["--distribution", "Ubuntu"],
    ["--distribution", "Ubuntu"],
    ["--terminate", "Ubuntu"],
    ["--distribution", "Ubuntu"],
    ["--distribution", "Ubuntu"],
  ]);
});

test("does not restart a replacement with the same name", async () => {
  const { windows, machines, linux, state, setup, calls } = fixture();
  windows.state.registry = both;
  rmSync(windows.systemd, { recursive: true });
  machines.start();
  await state({ state: "not-installed", reason: "no-systemd" });
  windows.command("sh", "cat >/dev/null; echo WHALESHARK-SETUP");
  const restart = linux.restart.bind(linux);
  vi.spyOn(linux, "restart").mockImplementation((...args) => {
    windows.state.registry = systems(ids.debian, [{ id: ids.debian, name: "Ubuntu" }]);
    return restart(...args);
  });
  const reply = await setup.invoke("enableSystemd", "local", ids.ubuntu);
  expect(calls.some((call) => call.includes("--terminate"))).toBe(false);
  expect(reply.ok).toBe(false);
});

describe("the space for the server", () => {
  const mib = 1024;
  async function install(inLinux: number, readFree: ReadFree) {
    const f = fixture(readFree);
    const values =
      '"Version"=dword:00000002\r\n"DefaultUid"=dword:000003e8\r\n"BasePath"="D:\\\\Linux"\r\n';
    f.windows.state.registry = systems(ids.ubuntu, [{ id: ids.ubuntu, name: "Ubuntu", values }]);
    f.windows.command("df", `echo "disk 9 9 ${inLinux} 9% /"`);
    f.windows.command("curl", `touch "${join(root, "downloaded")}"; exit 7`);
    f.linux.connection.start();
    await f.state({ state: "not-installed", reason: "missing" });
    const reply = await f.setup.invoke("install", "local");
    expect(reply.ok).toBe(false);
    return { message: reply.message, downloaded: existsSync(join(root, "downloaded")) };
  }

  test("a full Windows drive is named, though Linux shows room", async () => {
    expect(await install(1_000_000 * mib, async () => 300 * mib * 1024)).toEqual({
      message:
        "Drive D: of Windows is too full. The server needs 700 MB free there, and only 300 MB are. Make room, then try again.",
      downloaded: false,
    });
  });

  test("the smaller of the two is named", async () => {
    expect(await install(200 * mib, async () => 300 * mib * 1024)).toEqual({
      message:
        "Linux on this computer is too full. The server needs 700 MB free there, and only 200 MB are. Make room, then try again.",
      downloaded: false,
    });
  });

  test.each<[string, ReadFree]>([
    ["has room", async () => 700 * mib * 1024],
    ["cannot be read", () => Promise.reject(new Error("EPERM"))],
  ])("goes on when the drive %s", async (_name, readFree) => {
    const { message, downloaded } = await install(1_000_000 * mib, readFree);
    expect(message).toContain("The server could not be downloaded.");
    expect(downloaded).toBe(true);
  });
});

test("finds a Windows folder in Linux", async () => {
  const { windows, linux } = fixture();
  windows.state.registry = both;
  mkdirSync(join(root, "a b"));
  windows.command("wslpath", `[ "$2" = 'C:\\a b' ] && echo '${root}/a b'`);
  expect(await linux.folder("C:\\a b")).toEqual({ path: join(root, "a b") });
  expect(await linux.folder("C:\\other")).toHaveProperty("message");
  expect(await linux.folder("\\\\server\\share")).toHaveProperty("message");
  expect(await linux.folder("\\\\wsl.localhost\\Ubuntu\\home")).toEqual({ path: "/home" });
});

test("a server that ran before is starting while Linux wakes up, until it is found missing", async () => {
  const choice = new ChoiceStore(root);
  choice.write({ system: ids.ubuntu, served: true });
  installServer();
  const { windows, machines, state, linux } = fixture();
  windows.state.registry = both;
  machines.start();
  await vi.waitFor(() => expect(windows.calls.some((call) => call[0] === "wsl.exe")).toBe(true));
  await vi.waitFor(() => expect(linux.connection.attempting).toBe(false));
  expect(linux.connection.state).toMatchObject({ state: "connecting", starting: true });
  rmSync(join(root, ".local"), { recursive: true });
  await machines.retry("local");
  await state({ state: "not-installed", reason: "missing" });
  expect(choice.read()).toEqual({ system: ids.ubuntu, served: false });
});

test("the holder is one program for each system, and hears that the app is done", async () => {
  const { Holder } = await import("./holder");
  const { spawn, spawned, calls } = fixture();
  const folder = join(root, ".local/share/whaleshark/server/current");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "node"), "#!/bin/sh\ncat > /dev/null\n");
  chmodSync(join(folder, "node"), 0o755);
  const holder = new Holder({ SystemRoot: "C:\\Windows" }, spawn);
  holder.hold("Ubuntu", "1.0.0");
  holder.hold("Ubuntu", "1.0.0");
  expect(calls).toEqual([
    [
      "cmd.exe",
      "/d",
      "/s",
      "/c",
      '""C:\\Windows\\System32\\wsl.exe" --distribution Ubuntu --cd ~ --exec /bin/sh -s hold"',
    ],
  ]);
  const ended = new Promise((resolve) => spawned[0]!.once("exit", resolve));
  holder.hold("Ubuntu", "2.0.0");
  const upgraded = spawned[1];
  const closed = upgraded && new Promise((resolve) => upgraded.once("exit", resolve));
  holder.release();
  expect(calls).toHaveLength(2);
  expect(await closed).toBe(0);
  expect(await ended).toBe(0);
  holder.hold("a & calc", "2.0.0");
  expect(calls).toHaveLength(2);
});
