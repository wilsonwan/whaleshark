import { spawn, type SpawnOptions } from "node:child_process";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { startLimitMs, type OpenCarrier, type ServerConnection } from "./server-connection";
import { BundleProblem, installWindowsBundle } from "./windows-bundle";

interface Options {
  resources: string;
  version: string;
  dataDir: string;
  env: NodeJS.ProcessEnv;
}

interface System {
  install: typeof installWindowsBundle;
  spawn(
    program: string,
    args: string[],
    options: SpawnOptions,
  ): {
    stdin: Writable | null;
    once(event: "error", listener: () => void): unknown;
    once(event: "exit", listener: (code: number | null) => void): unknown;
    unref(): void;
  };
  now(): number;
}

const cannotStart =
  "Windows could not start the server process. Check that Windows allows Whaleshark’s copy of node.exe to run.";
const noAnswer =
  "The Windows server did not answer within 60 seconds. Check the server logs and try again.";

function exited(code: number | null) {
  if (code === 4)
    return "The server cannot use its data folder. Check its permissions and free space, then try again.";
  return (
    "The Windows server exited before it answered" +
    (code === null ? "" : ` (code ${code})`) +
    ". Check the server logs and try again."
  );
}

function environment(source: NodeJS.ProcessEnv) {
  const env = { ...source };
  for (const name of Object.keys(env)) {
    if (/^(?:NODE_OPTIONS|ELECTRON_RUN_AS_NODE|WHALESHARK_DESKTOP_HOLD)$/i.test(name))
      delete env[name];
  }
  env.WHALESHARK_DESKTOP_HOLD = "stdin";
  return env;
}

type Connection = Pick<ServerConnection, "expectStart" | "forgetStart" | "retry">;

export function windowsStart(
  options: Options,
  system: System = { install: installWindowsBundle, spawn, now: Date.now },
) {
  let pending: { until: number } | undefined;
  let tried = false;
  let problem: string | undefined;
  let input: Writable | undefined;

  function release() {
    input?.destroy();
    input = undefined;
  }

  async function begin(connection: Connection) {
    tried = true;
    problem = undefined;
    const attempt = { until: system.now() + startLimitMs };
    pending = attempt;
    connection.expectStart();
    const fail = (message: string) => {
      if (pending !== attempt) return;
      pending = undefined;
      problem = message;
      connection.forgetStart();
      connection.retry();
    };
    const { resources, version, dataDir, env } = options;
    try {
      const { node, entry } = await system.install(
        join(resources, "server"),
        env.LOCALAPPDATA,
        version,
      );
      if (pending !== attempt) return;
      if (system.now() >= attempt.until) return fail(noAnswer);
      release();
      const child = system.spawn(node, ["--disable-sigusr1", entry, "run", "--data-dir", dataDir], {
        cwd: dirname(node),
        env: environment(env),
        stdio: ["pipe", "ignore", "ignore"],
        detached: true,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: false,
      });
      input = child.stdin ?? undefined;
      input?.on("error", () => {});
      child.once("error", () => fail(cannotStart));
      child.once("exit", (code) => {
        if (pending !== attempt) return;
        if (code === 3) connection.retry();
        else fail(exited(code));
      });
      child.unref();
    } catch (error) {
      fail(error instanceof BundleProblem ? error.message : cannotStart);
    }
  }

  function wrap(open: OpenCarrier, connection: () => Connection): OpenCarrier {
    return (events, kind) =>
      open(
        {
          ...events,
          connected() {
            tried = true;
            pending = undefined;
            problem = undefined;
            connection().forgetStart();
            events.connected();
          },
          failed(failure) {
            const server = connection();
            if (failure.code !== "ENOENT" && failure.code !== "ECONNREFUSED") {
              tried = true;
              pending = undefined;
              server.forgetStart();
              return events.failed(failure);
            }
            if (pending && system.now() >= pending.until) {
              server.forgetStart();
              pending = undefined;
              problem = noAnswer;
            }
            if (!pending && (!tried || kind === "person")) void begin(server);
            if (problem)
              return events.failed({
                message: problem,
                outcome: { state: "unavailable", message: problem },
              });
            events.failed(failure);
          },
        },
        kind,
      );
  }

  return {
    wrap,
    close() {
      pending = undefined;
      release();
    },
  };
}
