import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  appThatStartedThis,
  storageHeldMessage,
  storageHolder,
  waitForStorage,
  type RunningApp,
} from "./app-before";

const onLinux = test.runIf(process.platform === "linux");
const program = basename(process.execPath);
let profile: string;
let apps: ChildProcess[];

beforeEach(() => {
  profile = realpathSync(mkdtempSync(join(tmpdir(), "before-")));
  mkdirSync(join(profile, "Local Storage", "leveldb"), { recursive: true });
  apps = [];
});
afterEach(async () => {
  for (const app of apps)
    if (app.exitCode === null && app.signalCode === null) {
      app.kill("SIGKILL");
      await once(app, "exit");
    }
  rmSync(profile, { recursive: true, force: true });
});

/** A stand-in for an app that has the storage open. SQLite locks a file the way Chromium does. */
async function appWithStorage(closesAfter?: number, endsAfter?: number): Promise<RunningApp> {
  const text = `
    const { DatabaseSync } = require("node:sqlite");
    const storage = new DatabaseSync(process.argv[1]);
    storage.exec("BEGIN EXCLUSIVE");
    process.stdout.write("open");
    const [closes, ends] = process.argv.slice(2).map(Number);
    if (closes) setTimeout(() => storage.close(), closes);
    setTimeout(() => process.exit(), ends || 60000);`;
  const app = spawn(
    process.execPath,
    [
      "-e",
      text,
      join(profile, "Local Storage", "leveldb", "LOCK"),
      String(closesAfter ?? 0),
      String(endsAfter ?? 0),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  apps.push(app);
  await once(app.stdout!, "data");
  return appThatStartedThis(program, app.pid)!;
}

function timed<T>(run: () => T) {
  const start = performance.now();
  return { result: run(), ms: performance.now() - start };
}

onLinux("a start with nothing before it does not wait", () => {
  expect(storageHolder(profile)).toBeUndefined();
  const { result, ms } = timed(() => waitForStorage(profile));
  expect(result).toBeUndefined();
  expect(ms).toBeLessThan(500);
  expect(waitForStorage(join(profile, "not there"))).toBeUndefined();
});

onLinux("the app that started this one is found by its program", async () => {
  const child = await appWithStorage();
  expect(child.pid).toBe(apps[0]!.pid);
  expect(storageHolder(profile)).toBe(child.pid);
  expect(appThatStartedThis("another program", child.pid)).toBeUndefined();
});

onLinux("a new app waits until the one before has closed the storage and ended", async () => {
  const before = await appWithStorage(200, 600);
  const { result, ms } = timed(() => waitForStorage(profile, before));
  expect(result).toBeUndefined();
  expect(ms).toBeGreaterThan(300);
  expect(storageHolder(profile)).toBeUndefined();
  await once(apps[0]!, "exit");
  expect(apps[0]!.signalCode).toBeNull();
});

onLinux("the app before is ended when it is stuck with the storage open", async () => {
  const before = await appWithStorage();
  process.kill(before.pid, "SIGSTOP");
  expect(waitForStorage(profile, before, 100)).toBeUndefined();
  expect(storageHolder(profile)).toBeUndefined();
  await once(apps[0]!, "exit");
  expect(apps[0]!.signalCode).toBe("SIGKILL");
});

onLinux("an app that is stuck without the storage is left alone", async () => {
  const before = await appWithStorage(1);
  await expect.poll(() => storageHolder(profile)).toBeUndefined();
  expect(waitForStorage(profile, before, 100)).toBeUndefined();
  expect(process.kill(before.pid, 0)).toBe(true);
});

onLinux("a process that did not start this app is never ended, but named", async () => {
  const other = await appWithStorage();
  expect(waitForStorage(profile, undefined, 100)).toBe(other.pid);
  expect(waitForStorage(profile, { ...other, started: "1" }, 100)).toBe(other.pid);
  expect(process.kill(other.pid, 0)).toBe(true);
  expect(storageHeldMessage(other.pid)).toContain(`End process ${other.pid} or restart`);
});
