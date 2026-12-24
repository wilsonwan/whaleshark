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
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { checkDisplay } from "./electron-process.ts";

const stepMs = 45_000;

async function until<T>(what: string, look: () => T | Promise<T>): Promise<NonNullable<T>> {
  const end = Date.now() + stepMs;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Gave up waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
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

/** Puts a new file in the place of a running AppImage, as an update does, and has the app start again from it. */
export async function checkRestart(source: string, root: string) {
  const folder = join(root, "restart");
  mkdirSync(folder, { mode: 0o700 });
  const name = `pin-${process.pid}.AppImage`;
  const path = join(folder, name);
  const next = join(folder, ".next");
  copyFileSync(source, path);
  copyFileSync(source, next);
  const port = await freePort();
  const app = spawn(path, [...checkDisplay(process.env).args, `--remote-debugging-port=${port}`], {
    cwd: root,
    stdio: "inherit",
    detached: true,
  });
  let ended = false;
  app.once("exit", () => (ended = true));
  app.once("error", () => (ended = true));
  try {
    const first = await until("the app to open", () => {
      if (ended) throw new Error("The AppImage did not start");
      return shownPage(port);
    });
    await until("the page to be ready", async () =>
      JSON.stringify(
        await evaluate(first, "typeof globalThis.whaleshark?.window?.restart"),
      ).includes("function"),
    );
    const [mounted] = mountsOf(name);
    linkSync(path, join(folder, `.${name}.before`));
    renameSync(next, path);
    await evaluate(first, "whaleshark.window.restart()");
    await until("the app that was replaced to end", () => ended);
    await until("the new app to open", async () => (await shownPage(port))?.id !== undefined);
    await until("the version before to go", () => readdirSync(folder).join() === name);
    await until("the old mount to go", () => {
      const now = mountsOf(name);
      return now.length === 1 && now[0] !== mounted;
    });
  } finally {
    endAll(name);
  }
}
