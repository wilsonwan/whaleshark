// Runs with the bundle's own Node on Windows, so it imports nothing but Node's own modules.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const quickMs = 60_000;
const startMs = 120_000;

/** The command line that makes `cmd.exe` run a launcher whose path may hold spaces. */
export function launcherCommand(launcher: string, args: readonly string[]): string {
  for (const text of [launcher, ...args])
    if (/["%^&|<>!\r\n]/.test(text)) throw new Error(`${text} cannot be passed to cmd.exe`);
  return `"${[launcher, ...args].map((text) => `"${text}"`).join(" ")}"`;
}

/** What the bundle's Node runs to load every native part and to start a terminal. */
export const nativeProbe = `
import { createRequire } from "node:module";
import { join } from "node:path";
import { libraryPath } from "transcribe-cpp";
const require = createRequire(join(process.cwd(), "probe.js"));
require("koffi");
require("onnxruntime-node");
const terminal = require("node-pty").spawn("cmd.exe", ["/d", "/c", "echo whaleshark-terminal"], {});
let seen = "";
terminal.onData((text) => { seen += text; });
terminal.onExit(({ exitCode }) => {
  console.log(JSON.stringify({ library: libraryPath(), exitCode, seen: seen.includes("whaleshark-terminal") }));
  process.exit(0);
});
`;

function launch(launcher: string, args: readonly string[], cwd: string): ChildProcess {
  return spawn("cmd.exe", ["/d", "/s", "/c", launcherCommand(launcher, args)], {
    cwd,
    windowsVerbatimArguments: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function ended(child: ChildProcess, ms: number, what: string) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    let out = "";
    let err = "";
    child.stdout?.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.stderr?.setEncoding("utf8").on("data", (text: string) => (err += text));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out after ${ms} ms waiting for ${what}: ${err || out}`));
    }, ms);
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

/**
 * Copies the bundle into a folder with a space in its name and runs it there: the launcher's
 * exit code, the server's start and answer, every native part, and a terminal. Throws at the
 * first problem, after stopping the server.
 */
export async function runWindowsBundle(bundle: string, log: (line: string) => void): Promise<void> {
  if (process.platform !== "win32") throw new Error("This check runs on Windows only");
  const root = mkdtempSync(join(tmpdir(), "ws bundle "));
  const copy = join(root, "server folder");
  const data = join(root, "data");
  const launcher = join(copy, "whaleshark-server.cmd");
  const node = join(copy, "node.exe");
  let server: ChildProcess | undefined;
  try {
    cpSync(bundle, copy, { recursive: true });
    const direct = spawnSync(node, ["lib/main.js", "no-such-command"], { cwd: copy });
    const through = await ended(launch(launcher, ["no-such-command"], root), quickMs, "a refusal");
    if (direct.status === 0 || through.code !== direct.status)
      throw new Error(
        `The launcher ended with ${through.code} where Node ended with ${direct.status}: ${through.err}`,
      );
    log(`ok: the launcher ends with Node's exit code, ${through.code}, from another folder`);

    server = launch(launcher, ["run", "--data-dir", data], root);
    const started = server;
    let errors = "";
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`The server did not listen in ${startMs} ms: ${errors}`)),
        startMs,
      );
      started.stderr?.setEncoding("utf8").on("data", (text: string) => {
        errors += text;
        if (/^Listening on /m.test(errors)) {
          clearTimeout(timer);
          resolve();
        }
      });
      started.once("close", (code) => {
        clearTimeout(timer);
        reject(new Error(`The server ended with ${code} before it listened: ${errors}`));
      });
    });
    log("ok: the server listens");

    const status = await ended(
      launch(launcher, ["status", "--data-dir", data], root),
      quickMs,
      "status",
    );
    if (status.code !== 0 || !status.out.includes("Server answers: yes"))
      throw new Error(`status ended with ${status.code}: ${status.out}${status.err}`);
    log("ok: status reports that the server answers");

    const probe = await ended(
      spawn(node, ["--input-type=module", "-e", nativeProbe], {
        cwd: copy,
        stdio: ["ignore", "pipe", "pipe"],
      }),
      quickMs,
      "the native parts",
    );
    if (probe.code !== 0) throw new Error(`The native parts do not load: ${probe.err}`);
    const told = JSON.parse(probe.out.trim().split("\n").at(-1) ?? "{}") as {
      library?: string;
      exitCode?: number;
      seen?: boolean;
    };
    const library = realpathSync(told.library ?? "");
    if (!library.toLowerCase().startsWith(`${realpathSync(copy)}${sep}`.toLowerCase()))
      throw new Error(`The speech engine's library ${library} is not inside the bundle`);
    if (told.exitCode !== 0 || told.seen !== true)
      throw new Error(`A terminal did not run a command: ${probe.out}`);
    log("ok: koffi, the speech engine and the voice's binding load, and a terminal runs a command");
  } finally {
    if (server?.pid !== undefined)
      spawnSync("taskkill", ["/pid", String(server.pid), "/t", "/f"], { stdio: "ignore" });
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

if (process.argv[1] !== undefined && import.meta.filename === realpathSync(process.argv[1])) {
  const [folder] = process.argv.slice(2);
  try {
    if (folder === undefined || !existsSync(join(folder, "bundle.json")))
      throw new Error(
        `Usage: node.exe scripts/run-windows-bundle.ts <bundle folder>; ${folder} holds ${folder && existsSync(folder) ? readdirSync(folder).join(", ") : "nothing"}`,
      );
    await runWindowsBundle(folder, console.log);
    console.log("The bundle runs on Windows");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
