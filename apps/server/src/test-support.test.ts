import { protocolMajor } from "@whaleshark/protocol";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  endpointPath,
  localSystem,
  type LocalSystem,
} from "../../../packages/local-server/src/local-server.ts";
import { standIn } from "../../../packages/local-server/src/test-system.ts";
import { Programs } from "./program.ts";
import { TestJobs } from "./test-jobs.ts";
import { processesWith } from "./test-processes.ts";
import {
  connectClient,
  fakeProgram,
  isolatedEnvironment,
  listenFakeServer,
  ping,
  RawClient,
  removeIsolatedEnvironment,
  startProcess,
  temporaryFolder,
  testEnvironment,
} from "./test-support.ts";

afterAll(removeIsolatedEnvironment);

test.each(["linux", "darwin", "win32"] as const)(
  "isolates the child environment on %s",
  (platform) => {
    const windows = platform === "win32";
    const system = new Programs(windows, {
      isFile: vi.fn(),
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    });
    const root = windows ? "D:\\Temp\\test" : "/private/test";
    const parent = {
      HOME: "personal",
      USERPROFILE: "personal",
      APPDATA: "personal",
      LOCALAPPDATA: "personal",
      PATH: "/bin",
      Path: "C:\\Tools",
      SYSTEMROOT: "C:\\Windows",
      ComSpec: "cmd.exe",
      PATHEXT: ".EXE;.CMD",
      WHALESHARK_COMPILE_CACHE: "shared",
      SESSION: "personal",
    };
    const env = testEnvironment(root, system, parent);
    expect(Object.values(env)).not.toContain("personal");
    expect(env.NODE_COMPILE_CACHE).toBe("shared");
    expect(env.XDG_CONFIG_HOME).toBe(root + (windows ? "\\config" : "/config"));
    expect(env.HOME).toBe(root + (windows ? "\\home" : "/home"));
    expect(env.PATH).toBe(root + (windows ? "\\bin;C:\\Tools" : "/bin:/bin"));
    expect(env).not.toHaveProperty("Path");
    if (windows) {
      expect(env).toMatchObject({
        USERPROFILE: env.HOME,
        HOMEDRIVE: "D:",
        HOMEPATH: "\\Temp\\test\\home",
        APPDATA: env.HOME + "\\AppData\\Roaming",
        LOCALAPPDATA: env.HOME + "\\AppData\\Local",
        SystemRoot: parent.SYSTEMROOT,
        ComSpec: parent.ComSpec,
        PATHEXT: parent.PATHEXT,
        TEMP: root,
      });
      expect(system.environment(env, { Path: "other" })).not.toHaveProperty("PATH");
    }
  },
);

test(
  "a fake agent preserves argument boundaries, both streams and a failing status",
  process.platform === "win32" ? { timeout: 35_000 } : {},
  async () => {
    const { path, remove } = await temporaryFolder();
    onTestFinished(remove);
    expect(
      [dirname(path), dirname(dirname(path))].map((dir) => realpathSync.native(dir)),
    ).toContain(realpathSync.native(tmpdir()));
    const cwd = join(path, "two words");
    mkdirSync(cwd);
    const args = ["", "a b", 'a"b', "&&", "%PATH%", "a b\\", "雪"];
    const program = fakeProgram(
      cwd,
      `
    import { writeSync } from "node:fs";
    writeSync(1, JSON.stringify([process.argv.slice(2), process.env.HOME]));
    writeSync(2, "diagnostic");
    process.exitCode = 23;
  `,
      args,
    );
    expect(program.command).toBe(process.execPath);
    expect(program.args[0]).toMatch(/\.mjs$/);
    const child = startProcess(program.args, { cwd });
    expect(await child.exited).toEqual({ code: 23, signal: null });
    expect(child.stderr().trim()).toBe("diagnostic");
    expect(JSON.parse(child.stdout())).toEqual([args, isolatedEnvironment().HOME]);
  },
);

test("a failure preparing a private folder leaves no temporary parent", async () => {
  let parent = "";
  await expect(
    temporaryFolder("win32", async (path) => {
      parent = dirname(path);
      throw new Error("Cannot verify the folder");
    }),
  ).rejects.toThrow(/Cannot verify/);
  expect(dirname(parent)).toBe(tmpdir());
  expect(existsSync(parent)).toBe(false);
});

test("a failed test can remove its folder after the Windows job and both streams close", async () => {
  const { path, remove } = await temporaryFolder("win32", async (path) => {
    mkdirSync(path);
    return path;
  });
  onTestFinished(remove);
  const jobs = new TestJobs();
  const system = jobs.system();
  const child = startProcess(["test"], { cwd: path }, system);
  await Promise.resolve();
  jobs.join(100, 101);
  expect(processesWith(path, "win32")).toEqual([100]);
  let presentAtClose = false;
  void child.exited.then(() => {
    presentAtClose = existsSync(path);
  });
  const failure = new Error("test failed");
  async function fail() {
    try {
      throw failure;
    } finally {
      const removing = remove();
      const { pipes } = jobs.starts[0]!;
      pipes[1]!.end();
      pipes[2]!.end();
      await removing;
    }
  }
  await expect(fail()).rejects.toBe(failure);
  expect(presentAtClose).toBe(true);
  expect(jobs.killed).toEqual([2n]);
  expect(jobs.jobs.get(1n)?.size).toBe(0);
  expect(processesWith(path, "win32")).toEqual([]);
  expect(existsSync(path)).toBe(false);
});

function close(server: Server) {
  return new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

async function exchange(path: string, system: LocalSystem) {
  const client = new RawClient(await connectClient(path, system));
  try {
    client.hello();
    expect(await client.waitFor((message) => message.type === "hello")).toMatchObject({
      protocol: protocolMajor,
      app: { name: "fake" },
    });
    client.write(ping(7));
    expect(await client.reply(7)).toMatchObject({ id: 7, result: {} });
  } finally {
    client.destroy();
  }
}

const folder = "D:\\private test";
const path = endpointPath(folder, "win32");

function listen(system: LocalSystem) {
  return listenFakeServer(path, protocolMajor, undefined, undefined, [], system, async (dir) =>
    system.realpath(dir),
  );
}

test("Windows publishes under lock, authenticates before hello and can restart", async () => {
  const { system, records, listeners } = standIn();
  for (let i = 0; i < 2; i++) {
    const server = await listen(system);
    try {
      expect(listeners.size).toBe(2);
      await expect(listen(system)).rejects.toThrow(/already running/);
      const record = records.get(path)!;
      const saved = JSON.parse(record.text);
      records.set(path, { ...record, text: JSON.stringify({ ...saved, token: "0".repeat(64) }) });
      await expect(connectClient(path, system)).rejects.toMatchObject({ code: "EACCES" });
      records.set(path, record);
      await exchange(path, system);
    } finally {
      await close(server);
    }
    expect(records.size).toBe(0);
    expect(listeners.size).toBe(0);
  }
});

test("failed publication releases the lock and close preserves a replacement record", async () => {
  const { system, records, listeners } = standIn();
  vi.spyOn(system.files, "rename").mockImplementationOnce(() => {
    throw Object.assign(new Error("failed"), { code: "EIO" });
  });
  await expect(listen(system)).rejects.toMatchObject({ code: "EIO" });
  expect(records.size).toBe(0);
  expect(listeners.size).toBe(0);
  const server = await listen(system);
  const replacement = { ...records.get(path)!, id: "different" };
  records.set(path, replacement);
  await close(server);
  expect(records.get(path)).toEqual(replacement);
  expect(listeners.size).toBe(0);
});

test.each(["linux", "darwin"] as const)("%s keeps the plain Unix endpoint", async (platform) => {
  const { system, listeners, records } = standIn(platform);
  const path = endpointPath("/private/test", platform);
  const server = await listenFakeServer(path, protocolMajor, undefined, undefined, [], system);
  try {
    expect([...listeners.keys()]).toEqual([path]);
    expect(records.size).toBe(0);
    await exchange(path, system);
  } finally {
    await close(server);
  }
});

test("the host can reopen the same private endpoint after closing", async () => {
  const { path, remove } = await temporaryFolder();
  onTestFinished(remove);
  const system = localSystem(process.platform);
  const address = endpointPath(path, system.platform);
  for (let i = 0; i < 2; i++) {
    const server = await listenFakeServer(address, protocolMajor);
    try {
      await exchange(address, system);
    } finally {
      await close(server);
    }
    expect(existsSync(address)).toBe(false);
  }
});
