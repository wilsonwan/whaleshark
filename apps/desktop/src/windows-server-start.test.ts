import { protocolMajor } from "@whaleshark/protocol";
import type { SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readFile, readdir, rename, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { FakeSocket } from "./fake-socket";
import {
  ServerConnection,
  startLimitMs,
  startRetryMs,
  type OpenCarrier,
} from "./server-connection";
import { temporaryFolder } from "./ssh/test-support";
import { BundleProblem, installWindowsBundle } from "./windows-bundle";
import { windowsStart } from "./windows-server-start";

async function fixture() {
  const temp = await temporaryFolder();
  onTestFinished(temp.remove);
  const local = join(temp.path, "Local Files");
  const root = join(local, "Whaleshark", "server");
  const resources = join(temp.path, "Program Files");
  const source = join(resources, "server");
  const version = "1.0.0";
  const entry = "server code/main.js";
  await mkdir(local);
  await mkdir(join(source, "server code"), { recursive: true });
  const files = [];
  for (const path of ["node.exe", entry, "server code/required.js"]) {
    await writeFile(join(source, path), path);
    files.push({
      path,
      size: Buffer.byteLength(path),
      sha256: createHash("sha256").update(path).digest("hex"),
    });
  }
  const manifest = { version, platform: "win32", arch: "x64", entry, files };
  const save = (data: unknown) => writeFile(join(source, "bundle.json"), JSON.stringify(data));
  await save(manifest);
  const install = () => installWindowsBundle(source, local, manifest.version);
  return { root, source, resources, local, manifest, install, save, version };
}

describe("the carried Windows server", () => {
  test("publishes once, reuses the same files and leaves other versions and conflicts alone", async () => {
    const { root, manifest, install, save } = await fixture();
    const first = await install();
    const before = await stat(first.node);
    expect(await install()).toEqual(first);
    expect((await stat(first.node)).ino).toBe(before.ino);
    manifest.version = "2.0.0";
    await save(manifest);
    const second = await install();
    expect((await readdir(root)).sort()).toEqual(["1.0.0", "2.0.0"]);
    expect(await readFile(first.entry, "utf8")).toBe(manifest.entry);
    await writeFile(second.entry, "keep this");
    await expect(install()).rejects.toThrow(/installed Windows server files differ/);
    expect(await readFile(second.entry, "utf8")).toBe("keep this");
  });

  test.each([
    "../outside",
    "C:/bad",
    "a\\b",
    "/absolute",
    "con.txt",
    "part./file",
    "part /file",
    "node.exe:extra",
    "NODE.EXE",
    "Server Code/other",
    "bundle.JSON",
    "a".repeat(513),
  ])("rejects unsafe path %s", async (path) => {
    const { manifest, save, install } = await fixture();
    manifest.files.push({ ...manifest.files[0]!, path });
    await save(manifest);
    await expect(install()).rejects.toThrow(BundleProblem);
  });

  test("checks the manifest, inventory and contents before publishing", async () => {
    const { manifest, save, install, root, source } = await fixture();
    const file = manifest.files[0]!;
    for (const change of [
      { platform: "linux" },
      { arch: "arm64" },
      { version: "1.1.0" },
      { entry: "absent" },
      { files: manifest.files.slice(1) },
      { files: Array(20_001).fill(file) },
      { extra: "x".repeat(4 * 1024 * 1024) },
      { files: [{ ...file, size: 12 }, ...manifest.files.slice(1)] },
    ]) {
      await save({ ...manifest, ...change });
      await expect(install()).rejects.toThrow(/missing or damaged/);
    }
    await save(manifest);
    await writeFile(join(source, file.path), "x".repeat(file.size));
    await expect(install()).rejects.toThrow(/missing or damaged/);
    await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("refuses overly long versions and distinguishes an unusable program folder", async () => {
    const { manifest, save, source, version } = await fixture();
    await expect(installWindowsBundle(source, undefined, version)).rejects.toThrow(
      /program folder/,
    );
    const long = version + "+" + "1".repeat(60);
    await save({ ...manifest, version: long });
    await expect(installWindowsBundle(source, undefined, long)).rejects.toThrow(
      /missing or damaged/,
    );
  });

  test("does not traverse a linked bundle folder or a junction in the program path", async () => {
    const { source, local, install } = await fixture();
    const link = join(local, "Whaleshark");
    await symlink(source, link, "junction");
    await expect(install()).rejects.toThrow(BundleProblem);
    await rename(link, join(local, "old link"));
    const code = join(source, "server code");
    const outside = join(local, "outside");
    await rename(code, outside);
    await symlink(outside, code, "junction");
    await expect(install()).rejects.toThrow(BundleProblem);
  });
});

function harness() {
  const install = vi.fn(async () => ({
    node: join("/Local Files", "Whaleshark", "server", "1.0.0", "node.exe"),
    entry: join("/Local Files", "Whaleshark", "server", "1.0.0", "server code", "main.js"),
  }));
  vi.useFakeTimers();
  const child = () =>
    Object.assign(new EventEmitter(), { stdin: new PassThrough(), unref: vi.fn() });
  const spawn = vi.fn((_program: string, _args: string[], _options: SpawnOptions) => child());
  const dataDir = "C:\\Users\\Test Person\\.whaleshark";
  const start = windowsStart(
    {
      resources: "/Program Files",
      env: { LOCALAPPDATA: "/Local Files", NODE_OPTIONS: "unsafe", Electron_Run_As_Node: "1" },
      dataDir,
      version: "1.0.0",
    },
    { install, spawn, now: Date.now },
  );
  const sockets: FakeSocket[] = [];
  let failure: string | undefined = "ENOENT";
  const open: OpenCarrier = (events) => {
    const socket = new FakeSocket(events);
    sockets.push(socket);
    const code = failure;
    if (code)
      queueMicrotask(() => {
        if (!socket.closed) events.failed({ code, message: code });
      });
    return {
      write: (bytes) => socket.write(bytes),
      unsentBytes: () => 0,
      close: () => socket.end(),
    };
  };
  const connection: ServerConnection = new ServerConnection({
    socket: "server.pipe.json",
    app: { name: "whaleshark-desktop", version: "1.0.0" },
    openCarrier: start.wrap(open, () => connection),
  });
  onTestFinished(() => {
    start.close();
    connection.close();
    vi.useRealTimers();
  });
  return {
    start,
    connection,
    spawn,
    install,
    sockets,
    dataDir,
    last: () => sockets.at(-1)!,
    failWith: (code?: string) => {
      failure = code;
    },
    wait: (ms = 0) => vi.advanceTimersByTimeAsync(ms),
  };
}

test("starts one hidden process with ordinary arguments, then waits for a compatible hello", async () => {
  const h = harness();
  h.connection.start();
  expect(h.connection.state).not.toHaveProperty("starting");
  await h.wait();
  expect(h.connection.state).toMatchObject({ state: "connecting", starting: true });
  h.connection.retry("person");
  await h.wait();
  await h.wait(startRetryMs);
  expect(h.install).toHaveBeenCalledOnce();
  const program = await h.install.mock.results[0]!.value;
  expect(h.spawn).toHaveBeenCalledExactlyOnceWith(
    program.node,
    ["--disable-sigusr1", program.entry, "run", "--data-dir", h.dataDir],
    expect.objectContaining({
      detached: true,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: false,
      stdio: ["pipe", "ignore", "ignore"],
      env: { LOCALAPPDATA: "/Local Files", WHALESHARK_DESKTOP_HOLD: "stdin" },
    }),
  );
  h.failWith();
  await h.wait(startRetryMs);
  expect(h.connection.state.state).toBe("connecting");
  h.last().hello();
  await h.wait();
  expect(h.connection.state.state).toBe("connected");
  const input = h.spawn.mock.results[0]!.value.stdin;
  expect(input.destroyed).toBe(false);
  h.start.close();
  expect(input.destroyed).toBe(true);
});

test("an existing server is reused even when its protocol differs", async () => {
  const h = harness();
  h.failWith();
  h.connection.start();
  h.last().hello(protocolMajor + 1);
  await h.wait();
  expect(h.connection.state.state).toBe("incompatible");
  expect(h.install).not.toHaveBeenCalled();
  expect(h.spawn).not.toHaveBeenCalled();
});

test.each(["EPERM", "EACCES", "EINVAL", "ETIMEDOUT"])(
  "a %s failure never starts a server",
  async (code) => {
    const h = harness();
    h.failWith(code);
    h.connection.start();
    await h.wait(5000);
    expect(h.connection.state).toMatchObject({
      state: "unavailable",
      message: expect.stringContaining(code),
    });
    expect(h.install).not.toHaveBeenCalled();
  },
);

test("a refused connection and lock contention lead to the winner", async () => {
  const h = harness();
  h.failWith("ECONNREFUSED");
  h.connection.start();
  await h.wait();
  h.failWith();
  h.spawn.mock.results[0]!.value.emit("exit", 3);
  await h.wait();
  h.last().hello();
  await h.wait();
  expect(h.connection.state.state).toBe("connected");
  h.last().end();
  h.failWith("ENOENT");
  await h.wait(5000);
  expect(h.connection.state).toMatchObject({ state: "not-running", connectedBefore: true });
  expect(h.spawn).toHaveBeenCalledOnce();
});

test.each([
  ["error", undefined, /start the server process/],
  ["exit", 1, /exited before/],
  ["exit", 4, /data folder/],
  ["timeout", undefined, /60 seconds/],
] as const)(
  "a child failure (%s, %s) waits for a person to start again",
  async (event, code, message) => {
    const h = harness();
    h.connection.start();
    await h.wait();
    if (event === "timeout") await h.wait(startLimitMs);
    else h.spawn.mock.results[0]!.value.emit(event, code);
    await h.wait();
    expect(h.connection.state).toMatchObject({
      state: "unavailable",
      message: expect.stringMatching(message),
    });
    await h.wait(startLimitMs);
    expect(h.spawn).toHaveBeenCalledOnce();
    h.connection.retry("person");
    await h.wait();
    expect(h.spawn).toHaveBeenCalledTimes(2);
  },
);

test("a missing bundle ends starting immediately without running a process", async () => {
  const h = harness();
  h.install.mockRejectedValueOnce(new BundleProblem("Reinstall Whaleshark."));
  h.connection.start();
  await h.wait();
  expect(h.connection.state).toMatchObject({
    state: "unavailable",
    message: "Reinstall Whaleshark.",
  });
  expect(h.spawn).not.toHaveBeenCalled();
});

test("retrying during a copy shares it, and quitting prevents a late spawn", async () => {
  const h = harness();
  let resolve!: (program: { node: string; entry: string }) => void;
  h.install.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  h.connection.start();
  await h.wait();
  h.connection.retry("person");
  await h.wait(startRetryMs * 3);
  expect(h.install).toHaveBeenCalledOnce();
  h.connection.close();
  h.start.close();
  resolve({ node: "node.exe", entry: "server.js" });
  await h.wait();
  expect(h.spawn).not.toHaveBeenCalled();
});
