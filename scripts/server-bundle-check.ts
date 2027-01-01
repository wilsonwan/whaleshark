import { checkGuestProgram } from "./guest-program-check.ts";
import { checkPiExtension } from "./pi-extension-check.ts";
import { fork, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { ClientConnection, type Hello } from "../packages/protocol/src/index.ts";
import { checkSearch } from "./search-check.ts";
import { serverApp } from "../apps/server/src/app.ts";
import { checkServer } from "../apps/server/src/check.ts";
import {
  launcherFileName,
  readManifest,
  verifyBundle,
  windowsLauncherFileName,
  type BundleArch,
  type BundleManifest,
  type BundleSystem,
} from "../apps/server/src/bundle/manifest.ts";
import { maxReleaseFileBytes, serverReleaseFileName } from "../apps/server/src/bundle/release.ts";
import { parseChildMessage } from "../apps/server/src/dictation/engine-messages.ts";
import { HostConnection, type HostEvents } from "../apps/server/src/terminals/host-connection.ts";
import { terminalsSocketName } from "../apps/server/src/terminals/host-protocol.ts";
import { systemSessionClock } from "../apps/server/src/timeline.ts";
import { quote } from "../apps/server/src/log.ts";
import { programBeside, socketPathFor } from "../apps/server/src/paths.ts";
import { videoProgramFile } from "../apps/server/src/devices/video-program.ts";
import { keptPackages } from "../apps/server/src/bundle/native.ts";
import {
  bundleProblem,
  libraryFileName,
  maxBundleBytes,
  noticesFileName,
} from "./bundle-problems.ts";
import { licenceText, tidy } from "./licences/entries.ts";
import { ownLicence } from "./licences/server.ts";
import { readNodeRuntime } from "./node-runtime.ts";
import {
  bundleDir,
  bundlePlatforms,
  bundleTargets,
  checkoutRoot,
  machinePlatform,
  type BundleTarget,
} from "./server-bundle.ts";
import { processEnded } from "./server-tarball.ts";
import { visualCppName, windowsLauncherText, windowsReleaseFileName } from "./windows-bundle.ts";

const maxCaptured = 64 * 1024;
const shownOutput = 1500;
const quickMs = 30_000;
const startMs = 60_000;
const stopMs = 15_000;
const maxBuiltFileBytes = 16 * 1024 * 1024;
const engineProgramName = "engine-program";
const terminalHostProgramName = "host-main";
const engineProgramCall = /\bprogramBeside(?:\$\d+)?\(import\.meta\.url, "engine-program"\)/g;
const unpackTimeoutMs = 5 * 60_000;
export const attachOkLine = "WHALESHARK-ATTACH 1 ok";
export const maxStatusLineBytes = 256;

/**
 * Throws unless exactly one module locates it and the path is the built entry
 * `lib/engine-program.js`.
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

/** The first reason the licences in the bundle's top folder do not cover what the bundle holds. */
function noticesProblem(
  bundle: string,
  arch: BundleArch,
  system: BundleSystem = "linux",
): string | undefined {
  const read = (name: string) => {
    const path = join(bundle, name);
    return existsSync(path) ? tidy(readFileSync(path, "utf8")) : "";
  };
  if (read("NODE-LICENSE") !== licenceText("node.txt"))
    return "The licence of Node in scripts/licences/texts/node.txt is not the one in the bundle";
  const notices = read(noticesFileName);
  if (!notices.includes(ownLicence(checkoutRoot)))
    return `${noticesFileName} does not hold Whaleshark's licence`;
  const named = new Set(notices.split(/[\s,]+/));
  const missing = keptPackages(arch, system).find(({ name }) => !named.has(name));
  if (missing) return `${noticesFileName} does not name ${missing.name}`;
  if (system === "linux" && !notices.includes(licenceText("libatomic.txt")))
    return `${noticesFileName} does not hold the licence of ${libraryFileName}`;
  if (system === "win32" && !notices.includes(visualCppName))
    return `${noticesFileName} does not name the ${visualCppName}`;
  if (!notices.includes(licenceText("scrcpy.txt")))
    return `${noticesFileName} does not hold the licence of ${videoProgramFile}`;
  return undefined;
}

/**
 * Reads the command line, or returns a message for people when it is wrong. The platform is the
 * machine's own unless `--platform` names another, and the bundle is that platform's folder
 * unless `--bundle` names another.
 */
export function parseCheckArgs(
  args: readonly string[],
  arch: string = process.arch,
): { bundle: string; platform: BundleTarget } | string {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: { bundle: { type: "string" }, platform: { type: "string" } },
      strict: true,
      allowPositionals: false,
    });
    const machine = machinePlatform(arch);
    const platform = bundleTargets.find((target) => target === (values.platform ?? machine));
    if (platform === undefined)
      return `The platform is ${bundleTargets.slice(0, -1).join(", ")} or ${bundleTargets.at(-1)}`;
    if (platform !== machine && bundlePlatforms[platform].system === "linux")
      return `This machine checks only ${machine} by running it`;
    return { bundle: values.bundle ?? bundleDir(platform), platform };
  } catch (error) {
    return (error as Error).message;
  }
}

/**
 * Splits `attach`'s output at the end of its first line. Returns undefined while that line has
 * not ended, and throws once more than `maxStatusLineBytes` came without a line end.
 */
export function splitStatusLine(bytes: Buffer): { line: string; rest: Buffer } | undefined {
  const end = bytes.indexOf(0x0a);
  if (end > maxStatusLineBytes || (end === -1 && bytes.length > maxStatusLineBytes)) {
    throw new Error(`attach wrote more than ${maxStatusLineBytes} bytes before a line end`);
  }
  if (end === -1) return undefined;
  return { line: bytes.subarray(0, end).toString("utf8"), rest: bytes.subarray(end + 1) };
}

/**
 * Returns the server's hello. Throws at the first problem, within `ms` for each step, with the
 * end of what it wrote to standard error; the caller ends the process then.
 */
export async function helloThroughAttach(attach: ChildProcess, ms: number): Promise<Hello> {
  const { stdin, stdout, stderr } = attach;
  if (!stdin || !stdout || !stderr) throw new Error("attach needs piped standard streams");
  const errors: Captured = { text: "", listeners: new Set() };
  stderr.setEncoding("utf8").on("data", (chunk: string) => capture(errors, chunk));
  const errorsEnded = new Promise<void>((resolve) => stderr.once("close", () => resolve()));
  stdin.on("error", () => {});
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    attach.once("error", (error) => {
      capture(errors, `${error.message}\n`);
      resolve({ code: null, signal: null });
    });
    attach.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const failed = (what: string) => new Error(`${what}: ${shown(errors.text)}`);
  const client = new ClientConnection({
    app: { name: "whaleshark-bundle-check", version: serverApp.version },
    write: (bytes) => {
      if (!stdin.destroyed) stdin.write(bytes);
    },
    close: () => stdin.end(),
  });
  let before: Buffer | undefined = Buffer.alloc(0);
  const status = new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      stdout.destroy();
      reject(error);
    };
    stdout.on("data", (chunk: Buffer) => {
      if (before === undefined) return client.receive(chunk);
      const bytes = Buffer.concat([before, chunk]);
      let split: ReturnType<typeof splitStatusLine>;
      try {
        split = splitStatusLine(bytes);
      } catch (error) {
        return fail(error as Error);
      }
      if (split === undefined) {
        before = bytes;
        return;
      }
      if (split.line !== attachOkLine) {
        const wrote = `attach wrote ${quote(split.line, 100)}, not ${attachOkLine}`;
        stdout.destroy();
        void within(errorsEnded, ms, "attach's standard error to end").then(
          () => reject(failed(wrote)),
          (cause: unknown) => reject(new Error(failed(wrote).message, { cause })),
        );

        return;
      }
      before = undefined;
      resolve();
      client.open();
      client.receive(split.rest);
    });
    stdout.once("end", () => {
      client.streamClosed();
      reject(failed("attach ended before its status line"));
    });
  });
  await within(status, ms, "attach's status line");
  const hello = await within(client.ready, ms, "the server's hello through attach").catch(
    (error: unknown) => {
      throw failed(`The server's hello did not come through attach (${(error as Error).message})`);
    },
  );
  client.close();
  const { code, signal } = await within(exited, ms, "attach to end after its input ended");
  if (code !== 0) throw failed(`attach ended with ${code ?? signal} after its input ended`);
  return hello;
}

/**
 * Unpacks the release file that the build wrote beside the bundle folder into `into`, with the
 * system `tar`, and throws unless it is a regular file of at most `maxBytes` that holds exactly
 * one folder, named like the file without `.tar.gz`, whose manifest equals `manifest` and whose
 * files match it. Returns the release file's path.
 */
export async function checkReleaseFile(
  bundle: string,
  manifest: BundleManifest,
  into: string,
  maxBytes = maxReleaseFileBytes,
): Promise<string> {
  const name =
    manifest.platform === "win32"
      ? windowsReleaseFileName(manifest.version)
      : serverReleaseFileName(manifest.version, manifest.arch);
  const top = name.slice(0, -".tar.gz".length);
  const file = join(dirname(bundle), name);
  const missing = new Error(`There is no release file ${name} beside the bundle`);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw missing;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) throw missing;
    if (stats.size > maxBytes) {
      throw new Error(
        `The release file ${name} has ${stats.size} bytes, over the limit of ${maxBytes}`,
      );
    }
    mkdirSync(into);
    const tar = spawn("tar", ["-xzf", "-", "-C", into], {
      stdio: [fd, "ignore", "pipe"],
      timeout: unpackTimeoutMs,
    });
    await processEnded(tar, "tar").catch((error: unknown) => {
      throw new Error(`The release file ${name} does not unpack: ${(error as Error).message}`);
    });
  } finally {
    closeSync(fd);
  }
  const names = readdirSync(into);
  if (names.length !== 1 || names[0] !== top) {
    throw new Error(`The release file ${name} does not hold exactly the one folder ${top}`);
  }
  const unpacked = readManifest(join(into, top), manifest.platform);
  if (!isDeepStrictEqual(unpacked, manifest)) {
    throw new Error(`The manifest in the release file ${name} is not the bundle's`);
  }
  const mismatch = verifyBundle(join(into, top), unpacked);
  if (mismatch !== undefined) {
    throw new Error(`The release file ${name} does not match its manifest: ${mismatch}`);
  }
  return file;
}

/**
 * Checks a bundle for Windows without running anything of it, so that it can be checked on the
 * machine that built it. Throws at the first problem, after removing what it unpacked.
 */
export async function checkWindowsBundle(options: {
  bundle: string;
  log: (line: string) => void;
  maxBytes?: number;
  nodeVersion?: string;
  /** The folder the release file is unpacked in. The system's temporary folder when missing. */
  tmpRoot?: string;
}): Promise<void> {
  const { bundle, log } = options;
  const platform = bundlePlatforms["win32-x64"];
  const nodeVersion = options.nodeVersion ?? readNodeRuntime().version;
  const root = mkdtempSync(join(options.tmpRoot ?? tmpdir(), "wsb-"));
  try {
    log(`Checking ${bundle} without running it`);
    const manifest = readManifest(bundle, "win32");
    const mismatch = verifyBundle(bundle, manifest);
    if (mismatch !== undefined)
      throw new Error(`The bundle does not match its manifest: ${mismatch}`);
    log(`ok: the manifest matches ${manifest.files.length} files, and the folder holds no other`);

    const problem = bundleProblem(bundle, platform, options.maxBytes ?? maxBundleBytes);
    if (problem !== undefined) throw new Error(problem);
    log(
      "ok: every program and library is whole and for Windows x64, none is missing, and the bundle is under the size limit",
    );

    if (readFileSync(join(bundle, windowsLauncherFileName), "latin1") !== windowsLauncherText)
      throw new Error(`${windowsLauncherFileName} is not the launcher the build writes`);
    log(`ok: ${windowsLauncherFileName} starts the bundle's own Node from the folder it is in`);

    const unnoticed = noticesProblem(bundle, manifest.arch, "win32");
    if (unnoticed !== undefined) throw new Error(unnoticed);
    log(
      "ok: the bundle carries the licences of Node and of every package in it, and names the runtime Windows needs",
    );

    if (manifest.node !== nodeVersion)
      throw new Error(`The manifest names Node ${manifest.node}, not the pinned ${nodeVersion}`);
    log(`ok: the manifest names Node ${nodeVersion}`);

    const releaseFile = await checkReleaseFile(bundle, manifest, join(root, "release"));
    log(`ok: ${releaseFile} unpacks to one folder that matches the bundle's manifest`);
  } finally {
    rmSync(root, { recursive: true, force: true });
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
  /** The machine's own when missing. Windows is checked without running it. */
  platform?: BundleTarget;
}): Promise<void> {
  if (options.platform === "win32-x64") return checkWindowsBundle(options);
  const { log } = options;
  const platform = bundlePlatforms[options.platform ?? machinePlatform()];
  const nodeVersion = options.nodeVersion ?? readNodeRuntime().version;
  const started = new Set<ChildProcess>();
  const root = mkdtempSync(join(options.tmpRoot ?? tmpdir(), "wsb-"));
  const copy = join(root, "bundle");
  const node = join(copy, "node");
  const dataDir = join(root, "data");
  const socketPath = socketPathFor(dataDir);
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

    if (manifest.arch !== platform.arch) {
      throw new Error(`The bundle is for ${manifest.arch}, and this machine is ${platform.arch}`);
    }
    const problem = bundleProblem(copy, platform, options.maxBytes ?? maxBundleBytes);
    if (problem !== undefined) throw new Error(problem);
    log(
      `ok: the bundle is for ${platform.arch}, holds no file for another platform, and is under the size limit`,
    );

    const unnoticed = noticesProblem(copy, manifest.arch);
    if (unnoticed !== undefined) throw new Error(unnoticed);
    log("ok: the bundle carries the licences of Node and of every package in it");

    const releaseFile = await checkReleaseFile(options.bundle, manifest, join(root, "release"));
    log(`ok: ${releaseFile} unpacks to one folder that matches the bundle's manifest`);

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
    const answer = await checkServer(dataDir, quickMs);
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

    await checkSearch(dataDir, quickMs);
    log("ok: the server finds words with SQLite's full text search");

    const launcherLink = join(root, "current");
    symlinkSync(copy, launcherLink);
    const askUntil = Date.now() + quickMs;
    for (;;) {
      const asked = launch(
        join(launcherLink, launcherFileName),
        ["record", "summary", "--json", "--data-dir", dataDir],
        { ...spawnOptions, cwd: root },
      );
      const told = await finished(asked, quickMs, "record summary");
      if (told.code === 0 && told.out.includes('"operation": "server_start"')) break;
      if (Date.now() > askUntil) {
        throw new Error(
          `${launcherFileName} record summary ended with ${told.code ?? told.signal} and did not tell of the server's start: ${shown(told.err || told.out)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    log(`ok: ${launcherFileName} answers from the record of the running server`);

    const attach = spawn(
      node,
      ["--disable-sigusr1", "lib/main.js", "attach", "--data-dir", dataDir],
      { ...spawnOptions, stdio: ["pipe", "pipe", "pipe"] },
    );
    started.add(attach);
    attach.once("exit", () => started.delete(attach));
    const attached = await helloThroughAttach(attach, quickMs);
    if (attached.app.version !== manifest.version) {
      throw new Error(
        `The server says through attach that it is version ${quote(attached.app.version)}, not ${manifest.version}`,
      );
    }
    log("ok: attach relays a hello to the server and ends with 0 when its input ends");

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

    await checkPiExtension(join(copy, "lib/pi-extension.js"), root, node);
    log("ok: the Pi extension registers the supplied server");

    log(`ok: ${await checkGuestProgram(copy, env, root)}`);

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
      lateCommand: () => {},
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
