import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const standInPath = fileURLToPath(new URL("./stand-in-ssh.ts", import.meta.url));

/** What the stand-in `ssh` does. Each field is optional; read again at each run. */
export interface StandInScript {
  /** What `ssh -V` prints on standard error. */
  version?: string;
  /** What `ssh -G` prints. */
  config?: string;
  /** Printed on standard error before the link runs. */
  stderr?: string;
  /** Printed on standard output before the remote command runs. */
  stdout?: string;
  /** Ends with this code instead of running the remote command. */
  exit?: number;
  /** Stays alive until killed, running nothing. */
  hang?: boolean;
  /** `ssh -V` and `ssh -G` never answer. */
  queriesHang?: boolean;
  /** Ignores SIGTERM. */
  ignoreTerm?: boolean;
  /** The `HOME` of the remote command. */
  home?: string;
  /** More variables for the remote command; null removes one. */
  env?: Record<string, string | null>;
}

/** One run of the stand-in `ssh`, as it recorded itself. */
export interface StandInCall {
  args: string[];
  pid: number;
  env: Record<string, string | null>;
  ppid?: number;
  pgrp?: number;
  session?: number;
  /** 0 when the process has no controlling terminal. */
  ttyNr?: number;
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
  Writes a stand-in `ssh` into the folder and returns the folder, to put first on `PATH`. The
  stand-in records its arguments and environment, answers `-V` and `-G` as `setStandIn` scripts,
  and otherwise runs the remote command with `sh -c`.
*/
export function writeStandInSsh(folder: string): string {
  mkdirSync(folder, { recursive: true });
  const program = join(folder, "ssh");
  writeFileSync(
    program,
    `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(standInPath)} ${quoted(folder)} "$@"\n`,
  );
  chmodSync(program, 0o755);
  setStandIn(folder, {});
  return folder;
}

/** Replaces what the stand-in does from the next run on. */
export function setStandIn(folder: string, script: StandInScript): void {
  writeFileSync(join(folder, "script.json"), JSON.stringify(script));
}

/** Every run so far, oldest first. */
export function standInCalls(folder: string): StandInCall[] {
  try {
    return readFileSync(join(folder, "calls.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as StandInCall);
  } catch {
    return [];
  }
}

/** The pids of the runs that have set themselves up: signal handlers are in place. */
export function standInReady(folder: string): number[] {
  try {
    return readFileSync(join(folder, "ready.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map(Number);
  } catch {
    return [];
  }
}

/** The runs that were links: the ones with a remote command. */
export function standInLinks(folder: string): StandInCall[] {
  return standInCalls(folder).filter(
    (call) => call.args.includes("--") && !call.args.includes("-G"),
  );
}

export interface ServerShim {
  /** The server's `src/main.ts`, whose `attach` the remote command runs. */
  main: string;
  /** The data folder `attach` joins. */
  dataDir: string;
  /** `usage` makes an old server that has no `attach`. */
  kind?: "attach" | "usage";
}

/**
  Installs a server where the remote command looks for it, under `home`: a `current/node` that
  runs the checkout's server source, so the remote command's `attach` is the real one.
*/
export function writeServerShim(home: string, shim: ServerShim): void {
  const current = join(home, ".local", "share", "whaleshark", "server", "current");
  mkdirSync(join(current, "lib"), { recursive: true });
  writeFileSync(join(current, "lib", "main.js"), "");
  const body =
    shim.kind === "usage"
      ? `echo "Unknown command: $2" >&2\nexit 2\n`
      : `exec ${quoted(process.execPath)} --disable-sigusr1 ${quoted(shim.main)} "$2" --data-dir ${quoted(shim.dataDir)}\n`;
  writeFileSync(join(current, "node"), `#!/bin/sh\n${body}`);
  chmodSync(join(current, "node"), 0o755);
}
