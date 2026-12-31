import { writeTestShell } from "../apps/server/src/terminals/test-shell.ts";
import { explainRecord } from "./failed-records.ts";
import { terminalProcesses } from "./smoke-terminals.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { connectLocalServer, localSystem } from "../packages/local-server/src/local-server.ts";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  commitAll,
  initRepository,
  testGitEnvironment,
} from "../apps/server/src/git-test-support.ts";
import { ClientConnection } from "../packages/protocol/src/index.ts";

const testEntryPath = fileURLToPath(new URL("../apps/server/src/test-entry.ts", import.meta.url));

export const listenTimeoutMs = 30_000;

export const smokeProjectName = "smoke-project";

export const smokeSessionName = "smoke-session";

export interface SmokeFolders {
  dataDir: string;
  userData: string;
  home: string;
  /** A folder named `smoke-project` in the home folder, for the check to add as a project. */
  project: string;
  session: string;
}

export interface SignalSource {
  on(signal: "SIGINT" | "SIGTERM", listener: (signal: NodeJS.Signals) => void): unknown;
  off(signal: "SIGINT" | "SIGTERM", listener: (signal: NodeJS.Signals) => void): unknown;
}

export interface SmokeOptions {
  server?: { executable: string; args: string[]; version: string };
  /** The environment the server runs in. The current one when missing. */
  env?: NodeJS.ProcessEnv;
  /** Where the server's log and its record go when the check fails. */
  report?: (text: string) => void;
  signals?: SignalSource;
  /** The folder the temporary folders are made in. The system's when missing. */
  root?: string;
}

const stopSignals = ["SIGINT", "SIGTERM"] as const;

/** Adds the folder as a project, and resolves with the project's id. */
export async function addSmokeProject(
  dataDir: string,
  folder: string,
  version?: string,
): Promise<string> {
  const socket = await connectLocalServer(dataDir, localSystem(process.platform));
  const client = new ClientConnection({
    app: { name: "smoke", version: "0.0.0" },
    write: (bytes) => {
      if (!socket.destroyed) socket.write(bytes);
    },
    close: () => socket.end(),
  });
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
  socket.once("close", () => client.streamClosed());
  const failed = new Promise<never>((_resolve, reject) => socket.once("error", reject));
  client.open();
  try {
    return await Promise.race([
      (async () => {
        const hello = await client.ready;
        if (version !== undefined && hello.app.version !== version)
          throw new Error("The server version differs from the bundle");
        const { project } = await client.call("projects.add", { path: folder });
        return project.id;
      })(),
      failed,
    ]);
  } finally {
    client.close();
    socket.destroy();
  }
}

/**
  Runs a check against a server from this checkout or the packaged server. It makes the temporary folders: the data
  folder, the app's user data folder, and a home folder for the server that holds only the folders
  `smoke-project`, for the check to add as a project, and `smoke-session`, a project with no
  session when the check runs. It starts `run --data-dir <folder>` on the selected
  Node, waits until the server logs that it listens, and runs the check. Then it stops the server with SIGTERM and removes the folders, whether the check
  passed or failed. A SIGINT or SIGTERM at any point stops the server, lets the check end, and
  removes the folders too; the run then resolves with 128 plus the signal's number. Otherwise it
  resolves with the check's exit code, or 1 when the server did not start or exited with a code
  other than 0, in which case it reports the server's log. When the check did not pass, it also
  reports what the server's record says, and keeps the whole record.
*/
export async function runSmoke(
  check: (folders: SmokeFolders, exited: Promise<unknown>) => Promise<number>,
  options: SmokeOptions = {},
): Promise<number> {
  const report = options.report ?? ((text) => process.stderr.write(text));
  const signals = options.signals ?? process;
  const root = options.root ?? tmpdir();
  let interrupted: NodeJS.Signals | undefined;
  let child: ChildProcess | undefined;
  let running = false;
  const changed = new Set<() => void>();
  const notify = () => {
    for (const listener of changed) listener();
  };
  const onSignal = (signal: NodeJS.Signals) => {
    interrupted ??= signal;
    if (running) child?.kill("SIGTERM");
    notify();
  };
  for (const signal of stopSignals) signals.on(signal, onSignal);
  const folders: string[] = [];
  let exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
  let terminals: ReturnType<typeof terminalProcesses> | undefined;
  let log = "";
  let dataFolder: string | undefined;
  let passed = false;
  const started = Date.now();
  const reportRecord = async () => {
    const text =
      dataFolder &&
      (await explainRecord(dataFolder, { name: "smoke", from: started }).catch(
        (error: unknown) => `The server's record cannot be read: ${String(error)}`,
      ));
    if (text) report(`${text}\n`);
  };
  const fail = (reason: string) => {
    report(`${reason}\nThe server's log:\n${log}`);
    return 1;
  };
  const interruptedCode = () => {
    report(`The check was stopped by ${interrupted}\n`);
    return 128 + (interrupted ? constants.signals[interrupted] : 0);
  };
  try {
    const dataDir = await mkdtemp(join(root, "ws-smoke-"));
    folders.push(dataDir);
    dataFolder = dataDir;
    const userData = await mkdtemp(join(root, "whaleshark-smoke-"));
    folders.push(userData);
    const home = await mkdtemp(join(root, "ws-smoke-home-"));
    folders.push(home);
    const project = join(home, smokeProjectName);
    await mkdir(project);
    const session = join(home, smokeSessionName);
    await mkdir(session);
    await writeFile(join(session, "notes.txt"), "Notes for the smoke session");
    await writeFile(join(session, "AGENTS.md"), "Instructions that make the folder ask for trust");
    if (interrupted) return interruptedCode();
    if (!options.server) {
      const git = testGitEnvironment(userData);
      try {
        initRepository(git, session);
        commitAll(git, session, "Start the smoke project");
      } catch (cause) {
        throw new Error("The worktree smoke check needs Git 2.34.0 or newer.", { cause });
      }
    }

    const shell = options.server ? undefined : writeTestShell(join(userData, "bin"));
    if (shell) terminals = terminalProcesses(dataDir, shell);
    const server = spawn(
      options.server?.executable ?? process.execPath,
      [
        ...(options.server?.args ?? ["--disable-sigusr1", testEntryPath, "sessions"]),
        "run",
        "--data-dir",
        dataDir,
      ],
      {
        env: {
          ...(options.env ?? process.env),
          HOME: home,
          ...(!options.server && {
            SHELL: shell,
            WHALESHARK_TERMINAL_HOST: "detached",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: join(userData, "home", ".gitconfig"),
          }),
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    child = server;
    running = true;
    server.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      log += chunk;
      notify();
    });
    exited = new Promise((resolve) => {
      server.once("exit", (code, signal) => resolve({ code, signal }));
      server.once("error", (error) => {
        log += `${String(error)}\n`;
        resolve({ code: null, signal: null });
      });
    });
    void exited.then(() => {
      running = false;
      notify();
    });

    const listening = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), listenTimeoutMs);
      const look = () => {
        if (/^Listening on /m.test(log) || !running || interrupted) {
          clearTimeout(timer);
          changed.delete(look);
          resolve(running && !interrupted);
        }
      };
      changed.add(look);
      look();
    });
    if (interrupted) return interruptedCode();
    if (!listening) return fail("The server did not start listening");
    try {
      await addSmokeProject(dataDir, session, options.server?.version);
    } catch (error) {
      return fail(`Adding the smoke project failed: ${String(error)}`);
    }
    if (interrupted) return interruptedCode();
    const result = await check({ dataDir, userData, home, project, session }, exited);
    if (running) server.kill("SIGTERM");
    const { code, signal } = await exited;
    if (interrupted) return interruptedCode();
    if (code !== 0) {
      return fail(`The server exited with ${code === null ? `signal ${signal}` : `code ${code}`}`);
    }
    passed = result === 0;
    return result;
  } finally {
    if (running) {
      child?.kill("SIGKILL");
      await exited;
    }
    await terminals?.stop();
    if (!passed && !interrupted) await reportRecord();
    for (const folder of folders) await rm(folder, { recursive: true, force: true });
    for (const signal of stopSignals) signals.off(signal, onSignal);
  }
}
