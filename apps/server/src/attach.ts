import { connect, type Socket } from "node:net";
import type { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { exitCode } from "./exit.ts";
import { maxSocketPathBytes, resolveDataDir, socketPathFor } from "./paths.ts";

export type Connection =
  | { kind: "ok"; socket: Socket }
  | { kind: "not-running" }
  | { kind: "unusable"; code: string };

export const maxErrorLineBytes = 512;

const errorCode = /^[A-Z0-9_]{1,32}$/;

/** Holds the id of the phone whose key a program runs with. */
export const phoneVariable = "WHALESHARK_PHONE";
export const phoneGreetingPrefix = "WHALESHARK-PHONE 1 ";
export const phoneIdPattern = /^[0-9a-f]{32}$/;

/** Sent to the server before the client's own bytes, to name the phone whose key `attach` ran with. */
export function phoneGreeting(id: string): string {
  return `${phoneGreetingPrefix}${id}\n`;
}

/** The one line written before the relay; the app reads up to it and discards what came before. */
export function statusLine(connection: Connection): string {
  const reason = connection.kind === "unusable" ? `unusable ${connection.code}` : connection.kind;
  return `WHALESHARK-ATTACH 1 ${reason}\n`;
}

export function failedConnection(error: unknown): Exclude<Connection, { kind: "ok" }> {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === "ENOENT" || code === "ECONNREFUSED") return { kind: "not-running" };
  return {
    kind: "unusable",
    code: typeof code === "string" && errorCode.test(code) ? code : "UNKNOWN",
  };
}

export function connectSocket(path: string): Promise<Connection> {
  if (Buffer.byteLength(path) > maxSocketPathBytes) {
    return Promise.resolve({ kind: "unusable", code: "ENAMETOOLONG" });
  }
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      resolve({ kind: "ok", socket });
    });
    socket.once("error", (error) => resolve(failedConnection(error)));
  });
}

/** One line for standard error, without line breaks, cut to `maxErrorLineBytes` with its newline. */
export function errorLine(text: string): string {
  let line = text.replace(/[\r\n]+/g, " ").slice(0, maxErrorLineBytes);
  while (Buffer.byteLength(line) > maxErrorLineBytes - 1) line = line.slice(0, -1);
  return `${line}\n`;
}

/**
 * Copies bytes both ways between the socket and `input`/`output` until the socket closes, and
 * resolves once `output` has taken everything. The end of `input` half-closes the socket. Each
 * direction holds only what its streams buffer before back-pressure stops the reading side. An
 * error on `output` is left to the caller.
 */
export function relay(socket: Socket, input: Readable, output: Writable): Promise<void> {
  return new Promise((resolve) => {
    input.once("error", () => socket.end());
    socket.on("error", () => {
      // A reset after connecting ends the relay through "close", like any other end of the server.
    });
    socket.once("close", () => output.write(new Uint8Array(0), () => resolve()));
    socket.pipe(output, { end: false });
    input.pipe(socket);
  });
}

type ParsedArgs = { dataDir: string | undefined; wait: boolean } | { error: string };

/** How long `--wait` gives a server that is starting to open its socket. */
export const attachWaitMs = 8_000;
const attachRetryMs = 200;

export async function connectWaiting(path: string, waitMs: number): Promise<Connection> {
  const until = performance.now() + waitMs;
  for (;;) {
    const connection = await connectSocket(path);
    if (connection.kind !== "not-running" || performance.now() >= until) return connection;
    await setTimeout(attachRetryMs);
  }
}

function parseAttachArgs(args: readonly string[]): ParsedArgs {
  let values: { "data-dir"?: string; wait?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: { "data-dir": { type: "string" }, wait: { type: "boolean" } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { error: (error as Error).message };
  }
  const dataDir = values["data-dir"];
  if (dataDir === "") return { error: "The option --data-dir needs a path." };
  return { dataDir, wait: values.wait ?? false };
}

export async function runAttach(args: readonly string[]): Promise<void> {
  let socket: Socket | undefined;
  const stop = () => {
    socket?.destroy();
    process.exit(0);
  };
  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM", "SIGPIPE"] as const) {
    process.on(signal, stop);
  }
  process.stdout.on("error", stop);

  const parsed = parseAttachArgs(args);
  if ("error" in parsed) {
    process.stderr.write(errorLine(`attach: ${parsed.error} (usage: attach [--data-dir <path>])`));
    process.exitCode = exitCode.usage;
    return;
  }
  const connection = await connectWaiting(
    socketPathFor(resolveDataDir(parsed.dataDir)),
    parsed.wait ? attachWaitMs : 0,
  );
  process.stdout.write(statusLine(connection));
  if (connection.kind !== "ok") {
    process.exitCode = connection.kind === "not-running" ? exitCode.notRunning : exitCode.unusable;
    return;
  }
  socket = connection.socket;
  const phone = process.env[phoneVariable] ?? "";
  if (phoneIdPattern.test(phone)) socket.write(phoneGreeting(phone));
  await relay(socket, process.stdin, process.stdout);
  process.exit(0);
}
