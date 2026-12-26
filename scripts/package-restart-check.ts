import { spawn } from "node:child_process";
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { storageHolder } from "../apps/desktop/src/app-before.ts";
import { checkDisplay } from "./electron-process.ts";

const stepMs = 45_000;
const holdMs = 2000;
const holdTries = 8;

async function until<T>(what: string, look: () => T | Promise<T>): Promise<NonNullable<T>> {
  const end = Date.now() + stepMs;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Gave up waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** The folders where the image called `name` is mounted, one for each app that runs from it. */
export function mountsOf(name: string, mounts = readFileSync("/proc/mounts", "utf8")) {
  return mounts
    .split("\n")
    .map((line) => line.split(" "))
    .filter(([source, , type]) => source === name && type?.startsWith("fuse"))
    .map(([, folder]) => folder!);
}

function endAll(name: string) {
  const folders = mountsOf(name);
  for (const pid of readdirSync("/proc").filter((entry) => /^\d+$/.test(entry)))
    try {
      const program = readlinkSync(`/proc/${pid}/exe`);
      if (folders.some((folder) => program.startsWith(folder + "/")))
        process.kill(Number(pid), "SIGKILL");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!["ENOENT", "EACCES", "ESRCH"].includes(code)) throw error;
    }
}

interface Target {
  id: string;
  type: string;
  webSocketDebuggerUrl: string;
}

/**
 * Chromium writes the port it chose and a new id into this file each time it starts, so two apps
 * that overlap never answer for each other.
 */
export function debuggerOf(portFile: string) {
  const [, port, id] = /^(\d+)\n\/devtools\/browser\/([\w-]+)$/.exec(portFile.trim()) ?? [];
  return port && id ? { port: Number(port), id } : undefined;
}

function runningDebugger(profile: string) {
  try {
    return debuggerOf(readFileSync(join(profile, "DevToolsActivePort"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function shownPage(port: number) {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/json`);
    return ((await reply.json()) as Target[]).find(({ type }) => type === "page");
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

async function evaluate(page: Target, expression: string) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  try {
    return await new Promise<unknown>((resolve, reject) => {
      socket.onerror = () => reject(new Error("The page cannot be reached"));
      socket.onopen = () =>
        socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression } }));
      socket.onmessage = ({ data }) =>
        resolve((JSON.parse(String(data)) as { result: { result: { value?: unknown } } }).result);
    });
  } finally {
    socket.close();
  }
}

function signal(pid: number, name: "SIGSTOP" | "SIGCONT") {
  try {
    return process.kill(pid, name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/**
 * Holds a process from the moment it lets another app start until that one has had time to open.
 * False when it had closed the storage or ended before it could be held.
 */
async function holdWhileItCloses(profile: string, pid: number) {
  const lock = join(profile, "SingletonLock");
  const end = Date.now() + stepMs;
  while (instanceAt(lock) === pid)
    if (Date.now() > end) throw new Error("Gave up waiting for the old app to close");
  const hasStorage = () => storageHolder(profile) === pid;
  if (!signal(pid, "SIGSTOP")) return false;
  if (hasStorage()) await new Promise((done) => setTimeout(done, holdMs));
  const held = hasStorage();
  return signal(pid, "SIGCONT") && held;
}

/** Chromium links this file to the name of the computer and the process of the one app that runs. */
function instanceAt(lock: string) {
  try {
    return Number(readlinkSync(lock).split("-").at(-1));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const read = (key: string) => `localStorage.getItem(${JSON.stringify(key)})`;
const write = (key: string) => `localStorage.setItem(${JSON.stringify(key)}, "kept")`;

async function ready(page: Target) {
  await until("the page to be ready", async () =>
    JSON.stringify(await evaluate(page, "typeof globalThis.whaleshark?.window?.restart")).includes(
      "function",
    ),
  );
}

interface Opened {
  id: string;
  page: Target;
}

/** The app that started after the one with the debugger `before`, once its page is ready. */
async function opened(profile: string, before: string): Promise<Opened> {
  const { port, id } = await until("the new app to start", () => {
    const running = runningDebugger(profile);
    return running?.id === before ? undefined : running;
  });
  const page = await until("the new app to open", () => shownPage(port));
  await ready(page);
  return { id, page };
}

async function expectKept(page: Target, key: string) {
  const answer = JSON.stringify(await evaluate(page, read(key)));
  if (!answer.includes('"kept"')) throw new Error(`The new app does not have ${key}: ${answer}`);
}

/**
 * Restarts while the old app is held with the web storage open. The new app must have what was
 * written before, and what it writes itself must be there after one more start.
 */
async function checkStorage(profile: string, running: Opened) {
  let app = running;
  for (let tries = 0; tries < holdTries; tries++) {
    const pid = instanceAt(join(profile, "SingletonLock"));
    if (!pid) throw new Error("The app does not hold its lock");
    await evaluate(app.page, write("check.before"));
    await evaluate(app.page, "whaleshark.window.restart()");
    const held = await holdWhileItCloses(profile, pid);
    app = await opened(profile, app.id);
    await expectKept(app.page, "check.before");
    if (!held) continue;
    await evaluate(app.page, write("check.after"));
    await evaluate(app.page, "whaleshark.window.restart()");
    app = await opened(profile, app.id);
    await expectKept(app.page, "check.after");
    return;
  }
  throw new Error("The old app was never held with its storage open");
}

export function replaceImage(folder: string, name: string, next: string) {
  const path = join(folder, name);
  const kept = join(folder, `.${name}.before`);
  linkSync(path, kept);
  linkSync(path, kept + ".identity");
  renameSync(next, path);
}

/** Puts a new file in the place of a running AppImage, as an update does, and has the app start again from it. */
export async function checkRestart(source: string, root: string) {
  const folder = join(root, "restart");
  mkdirSync(folder, { mode: 0o700 });
  const name = `pin-${process.pid}.AppImage`;
  const path = join(folder, name);
  const next = join(folder, ".next");
  copyFileSync(source, path);
  copyFileSync(source, next);
  const config = process.env.XDG_CONFIG_HOME;
  if (!config) throw new Error("Expected a configuration folder of its own");
  const profile = join(config, "whaleshark");
  const app = spawn(path, [...checkDisplay(process.env).args, "--remote-debugging-port=0"], {
    cwd: root,
    stdio: "inherit",
    detached: true,
  });
  let ended = false;
  app.once("exit", () => (ended = true));
  app.once("error", () => (ended = true));
  try {
    const old = await until("the app to start", () => {
      if (ended) throw new Error("The AppImage did not start");
      return runningDebugger(profile);
    });
    const first = await until("the app to open", () => {
      if (ended) throw new Error("The AppImage ended before it opened");
      return shownPage(old.port);
    });
    await ready(first);
    const [mounted] = mountsOf(name);
    replaceImage(folder, name, next);
    await evaluate(first, "whaleshark.window.restart()");
    await until("the app that was replaced to end", () => ended);
    const running = await opened(profile, old.id);
    await until("the version before to go", () => readdirSync(folder).join() === name);
    await until("the old mount to go", () => {
      const now = mountsOf(name);
      return now.length === 1 && now[0] !== mounted;
    });
    await checkStorage(profile, running);
  } finally {
    endAll(name);
  }
}
