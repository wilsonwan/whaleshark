import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const standInPath = fileURLToPath(new URL("./stand-in-ssh.ts", import.meta.url));

export interface StandInScript {
  setup?: "smoke" | "script";
  questions?: { prompt: string; kind?: "none" | "confirm"; expectedHash?: string }[];
  version?: string;
  config?: string;
  stderr?: string;
  stdout?: string;
  exit?: number;
  hang?: boolean;
  queriesHang?: boolean;
  ignoreTerm?: boolean;
  home?: string;
  /** null removes the variable. */
  env?: Record<string, string | null>;
}

export interface StandInCall {
  args: string[];
  pid: number;
  hasToken: boolean;
  env: Record<string, string | null>;
  ppid?: number;
  pgrp?: number;
  session?: number;
  /** 0 when the process has no controlling terminal. */
  ttyNr?: number;
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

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

export function setStandIn(folder: string, script: StandInScript): void {
  const next = join(folder, "script.json.next");
  writeFileSync(next, JSON.stringify(script));
  renameSync(next, join(folder, "script.json"));
}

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

export function standInLinks(folder: string): StandInCall[] {
  return standInCalls(folder).filter(
    (call) => call.args.includes("--") && !call.args.includes("-G") && call.args.at(-1) !== "sh -s",
  );
}

export interface ServerShim {
  main: string;
  dataDir: string;
  kind?: "attach" | "usage";
}

export function writeServerShim(home: string, shim: ServerShim): void {
  const current = join(home, ".local", "share", "whaleshark", "server", "current");
  mkdirSync(join(current, "lib"), { recursive: true });
  writeFileSync(join(current, "lib", "main.js"), "");
  const body =
    shim.kind === "usage"
      ? `echo "Unknown command: $2" >&2\nexit 2\n`
      : `shift\nexec ${quoted(process.execPath)} --disable-sigusr1 ${quoted(shim.main)} "$@" --data-dir ${quoted(shim.dataDir)}\n`;
  writeFileSync(join(current, "node"), `#!/bin/sh\n${body}`);
  chmodSync(join(current, "node"), 0o755);
}
