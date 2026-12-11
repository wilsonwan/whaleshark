import { fork, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkServer } from "../apps/server/src/check.ts";
import { readManifest, verifyBundle } from "../apps/server/src/bundle/manifest.ts";
import { parseChildMessage } from "../apps/server/src/dictation/engine-messages.ts";
import { HostConnection, type HostEvents } from "../apps/server/src/terminals/host-connection.ts";
import { terminalsSocketName } from "../apps/server/src/terminals/host-protocol.ts";
import { systemSessionClock } from "../apps/server/src/timeline.ts";
import { quote } from "../apps/server/src/log.ts";
import { programBeside, socketFileName } from "../apps/server/src/paths.ts";
import { bundleProblem, maxBundleBytes } from "./bundle-problems.ts";
import { readNodeRuntime } from "./node-runtime.ts";
import { defaultBundleDir } from "./server-bundle.ts";

const maxCaptured = 64 * 1024;
const shownOutput = 1500;
const quickMs = 30_000;
const startMs = 60_000;
const stopMs = 15_000;
const maxBuiltFileBytes = 16 * 1024 * 1024;
const engineProgramName = "engine-program";
const terminalHostProgramName = "host-main";
const engineProgramCall = /\bprogramBeside(?:\$\d+)?\(import\.meta\.url, "engine-program"\)/g;

/**
 * The path the built server starts the speech engine's program from, worked out as the one built
 * module in `lib` that locates it does. Throws unless exactly one module locates it and the path
 * is the built entry `lib/engine-program.js`.
 */
export function builtEngineProgram(bundle: string): string {
  const lib = join(bundle, "lib");
  const callers: string[] = [];
  for (const name of readdirSync(lib).sort()) {
    const path = join(lib, name);
    const stats = lstatSync(path);
    if (!stats.isFile()) continue;
    if (stats.size > maxBuiltFileBytes) {
      throw new Error(`${path} is larger than ${maxBuiltFileBytes} bytes`);
    }
    const calls = readFileSync(path, "utf8").match(engineProgramCall)?.length ?? 0;
    for (let count = 0; count < calls; count++) callers.push(path);
  }
  if (callers.length !== 1) {
    throw new Error(
      `The built server locates the engine program in ${callers.length} places, not in one`,
    );
  }
  const [caller = ""] = callers;
  const located = programBeside(pathToFileURL(caller).href, engineProgramName);
  const entry = join(lib, `${engineProgramName}.js`);
  if (located !== entry) {
    throw new Error(
      `The built server would start the engine program from ${located}, not ${entry}`,
    );
  }
  return located;
}

/** Reads the command line, or returns a message for people when it is wrong. */
export function parseCheckArgs(args: readonly string[]): { bundle: string } | string {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: { bundle: { type: "string" } },
      strict: true,
      allowPositionals: false,
    });
    return { bundle: values.bundle ?? defaultBundleDir };
  } catch (error) {
    return (error as Error).message;
  }
}

export function pathWithoutNode(
  path: string | undefined,
  hasNode: (folder: string) => boolean = (folder) => existsSync(join(folder, "node")),
): string {
  return (path ?? "")
    .split(delimiter)
    .filter((folder) => folder !== "" && !hasNode(folder))
    .join(delimiter);
}

/**
 * Home and every XDG folder are fresh folders under `root`; the runtime folder is empty, so
 * `systemctl --user` reaches no service manager.
 */
export function bundleEnvironment(root: string, path: string): NodeJS.ProcessEnv {
  const folder = (name: string) => {
    const full = join(root, name);
    mkdirSync(full, { recursive: true, mode: 0o700 });
    return full;
  };
  return {
    PATH: path,
    HOME: folder("home"),
    XDG_CONFIG_HOME: folder("config"),
    XDG_DATA_HOME: folder("share"),
    XDG_CACHE_HOME: folder("cache"),
    XDG_RUNTIME_DIR: folder("run"),
  };
}

interface Captured {
  text: string;
  listeners: Set<() => void>;
}

interface Launched {
  child: ChildProcess;
  stdout: Captured;
  stderr: Captured;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function capture(into: Captured, chunk: string): void {
  into.text = (into.text + chunk).slice(-maxCaptured);
  for (const listener of into.listeners) listener();
}

function shown(text: string): string {
  return quote(text.slice(-shownOutput).replaceAll("\n", " / "), shownOutput);
}

function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms waiting for ${what}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Copies the bundle to a temporary folder and checks it there with its own Node, a temporary home
 * and no other Node on `PATH`. Throws at the first problem, after stopping everything it started
 * and removing the copy.
 */
export async function checkServerBundle(options: {
  bundle: string;
  log: (line: string) => void;
  maxBytes?: number;
  nodeVersion?: string;
  /** The folder the temporary copy is made in. The system's temporary folder when missing. */
  tmpRoot?: string;
}): Promise<void> {
  const { log } = options;
  const nodeVersion = options.nodeVersion ?? readNodeRuntime().version;
  const started = new Set<ChildProcess>();
  const root = mkdtempSync(join(options.tmpRoot ?? tmpdir(), "wsb-"));
  const copy = join(root, "bundle");
  const node = join(copy, "node");
  const dataDir = join(root, "data");
  const socketPath = join(dataDir, socketFileName);
  const launch = (file: string, args: string[], spawnOptions: SpawnOptions): Launched => {
    const child = spawn(file, args, { ...spawnOptions, stdio: ["ignore", "pipe", "pipe"] });
    return observe(child);
  };
  const observe = (child: ChildProcess): Launched => {
    started.add(child);
    const stdout: Captured = { text: "", listeners: new Set() };
    const stderr: Captured = { text: "", listeners: new Set() };
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => capture(stdout, chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => capture(stderr, chunk));
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        child.once("error", (error) => {
          capture(stderr, `${error.message}\n`);
          resolve({ code: null, signal: null });
        });
        child.once("exit", (code, signal) => {
          started.delete(child);
          resolve({ code, signal });
        });
      },
    );
    return { child, stdout, stderr, exited };
  };
  try {
    log(`Checking ${options.bundle} in ${root}`);
    cpSync(options.bundle, copy, { recursive: true, verbatimSymlinks: true });
    const env = bundleEnvironment(root, pathWithoutNode(process.env.PATH));
    const spawnOptions: SpawnOptions = { cwd: copy, env };
    const finished = async (run: Launched, ms: number, what: string) => {
      const { code, signal } = await within(run.exited, ms, what);
      return { code, signal, out: run.stdout.text, err: run.stderr.text };
    };
    const runToEnd = async (args: string[], what: string) => {
      const run = launch(node, args, spawnOptions);
      const result = await finished(run, quickMs, what);
      if (result.code !== 0) {
        throw new Error(
          `${what} ended with ${result.code ?? result.signal}: ${shown(result.err || result.out)}`,
        );
      }
      return result.out;
    };

    const manifest = readManifest(copy);
    const mismatch = verifyBundle(copy, manifest);
    if (mismatch !== undefined)
      throw new Error(`The bundle does not match its manifest: ${mismatch}`);
    log(`ok: the manifest matches ${manifest.files.length} files, and the folder holds no other`);

    const problem = bundleProblem(copy, options.maxBytes ?? maxBundleBytes);
    if (problem !== undefined) throw new Error(problem);
    log("ok: the bundle holds no file for another platform, and it is under the size limit");

    if (manifest.node !== nodeVersion) {
      throw new Error(`The manifest names Node ${manifest.node}, not the pinned ${nodeVersion}`);
    }
    const printed = (await runToEnd(["--version"], "node --version")).trim();
    if (printed !== `v${nodeVersion}`) {
      throw new Error(`The bundle's node prints ${quote(printed)}, not v${nodeVersion}`);
    }
    log(`ok: the bundle's node is ${printed}`);

    const server = launch(
      node,
      ["--disable-sigusr1", "lib/main.js", "run", "--data-dir", dataDir],
      {
        ...spawnOptions,
      },
    );
    const listening = new Promise<void>((resolve, reject) => {
      const check = () => {
        if (/^Listening on /m.test(server.stderr.text)) resolve();
      };
      server.stderr.listeners.add(check);
      void server.exited.then(({ code, signal }) =>
        reject(
          new Error(
            `The server ended with ${code ?? signal} before it listened: ${shown(server.stderr.text)}`,
          ),
        ),
      );
      check();
    });
    await within(listening, startMs, "the server to listen");
    const answer = await checkServer(socketPath, quickMs);
    if (answer.kind !== "answers") {
      throw new Error(
        `The server did not answer a hello: ${answer.kind}, ${shown(server.stderr.text)}`,
      );
    }
    if (answer.hello.app.version !== manifest.version) {
      throw new Error(
        `The server says it is version ${quote(answer.hello.app.version)}, not ${manifest.version}`,
      );
    }
    if (answer.hello.protocol !== manifest.protocol) {
      throw new Error(
        `The server speaks protocol ${answer.hello.protocol}, not ${manifest.protocol}`,
      );
    }
    log(`ok: the server answers a hello on ${socketPath} with version ${manifest.version}`);

    const statusOut = await runToEnd(
      ["--disable-sigusr1", "lib/main.js", "status", "--data-dir", dataDir],
      "status",
    );
    if (!statusOut.includes("Server answers: yes")) {
      throw new Error(`status did not report that the server answers: ${shown(statusOut)}`);
    }
    log("ok: status reports that the server answers");

    server.child.kill("SIGTERM");
    const stopped = await finished(server, stopMs, "the server to stop");
    if (stopped.code !== 0) {
      throw new Error(
        `The server ended with ${stopped.code ?? stopped.signal} after SIGTERM: ${shown(stopped.err)}`,
      );
    }
    if (existsSync(socketPath))
      throw new Error(`The socket ${socketPath} is left after the server stopped`);
    log("ok: the server stops on SIGTERM with exit code 0 and removes its socket");

    const libraryOut = await runToEnd(
      [
        "--input-type=module",
        "-e",
        "import { libraryPath } from 'transcribe-cpp'; console.log(libraryPath());",
      ],
      "the import of transcribe-cpp",
    );
    const library = realpathSync(libraryOut.trim());
    if (!library.startsWith(`${realpathSync(copy)}${sep}`)) {
      throw new Error(`The speech engine's library ${library} is not inside ${copy}`);
    }
    log(`ok: transcribe-cpp loads its library from the bundle: ${library.slice(copy.length + 1)}`);

    const engine = observe(
      fork(builtEngineProgram(copy), ["real"], {
        execPath: node,
        execArgv: [],
        serialization: "advanced",
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        cwd: copy,
        env,
      }),
    );
    const ready = new Promise<string>((resolve, reject) => {
      engine.child.on("message", (message: unknown) => {
        const parsed = parseChildMessage(message);
        if (!parsed.ok) reject(new Error(`The engine program sent ${parsed.reason}`));
        else if (parsed.message.type !== "ready")
          reject(new Error("The engine program sent a reply before ready"));
        else resolve(parsed.message.system.library);
      });
      void engine.exited.then(({ code, signal }) =>
        reject(
          new Error(
            `The engine program ended with ${code ?? signal} before it was ready: ${shown(engine.stderr.text)}`,
          ),
        ),
      );
    });
    const version = await within(ready, startMs, "the engine program's ready message");
    if (version === "") throw new Error("The engine program names no library version");
    log(
      `ok: the engine program, started from lib/engine-program.js where the built server locates it, is ready with library ${quote(version, 100)}`,
    );
    engine.child.send({ id: 0, op: "close" });
    const closed = await finished(engine, stopMs, "the engine program to end");
    if (closed.code !== 0) {
      throw new Error(`The engine program ended with ${closed.code ?? closed.signal} after close`);
    }
    log("ok: the engine program ends when asked to close");

    const host = launch(
      node,
      ["--disable-sigusr1", `lib/${terminalHostProgramName}.js`, "--data", dataDir],
      spawnOptions,
    );
    const hostSocket = join(dataDir, terminalsSocketName);
    const hostEvents: HostEvents = {
      hello: () => {},
      output: () => {},
      changed: () => {},
      closed: () => {},
    };
    const answered = async (): Promise<HostConnection> => {
      for (;;) {
        const probe = await HostConnection.probe(hostSocket, hostEvents, systemSessionClock, log);
        if (probe.kind === "answered") return probe.connection;
        if (probe.kind !== "absent" && probe.kind !== "refused") {
          throw new Error(`The terminal host's socket was ${probe.kind}`);
        }
        if (host.child.exitCode !== null) {
          throw new Error(`The terminal host ended as it started: ${shown(host.stderr.text)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    const hostConnection = await within(answered(), startMs, "the terminal host's hello");
    log(`ok: the terminal host, started from lib/${terminalHostProgramName}.js, answers a hello`);
    hostConnection.stop();
    const hostEnded = await finished(host, stopMs, "the terminal host to end");
    if (hostEnded.code !== 0) {
      throw new Error(`The terminal host ended with ${hostEnded.code ?? hostEnded.signal}`);
    }
    if (existsSync(hostSocket))
      throw new Error(`The socket ${hostSocket} is left after the host ended`);
    log("ok: the terminal host ends when told to stop, and removes its socket");
  } finally {
    for (const child of started) child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
}
