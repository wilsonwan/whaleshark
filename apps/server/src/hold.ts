import { folderMode, fileMode } from "./private-files.ts";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import {
  connectLocalServer,
  localSystem,
} from "../../../packages/local-server/src/local-server.ts";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { ClientConnection, runningJob, sessionWorking } from "@whaleshark/protocol";
import type { SessionClock } from "./timeline.ts";
import { serverApp } from "./app.ts";
import { errorLine } from "./attach.ts";
import { exitCode } from "./exit.ts";
import { resolveDataDir } from "./paths.ts";

const answerMs = 5_000;

export interface HoldTimes {
  checkMs: number;
  /** How long after the last sign of an agent at work the hold ends. */
  idleMs: number;
}

export const holdTimes: HoldTimes = { checkMs: 5_000, idleMs: 60_000 };

/** Whether an agent works on the server, or left something running there. False as well when no server answers. */
export async function agentWorks(
  dataDir: string,
  system = localSystem(process.platform),
): Promise<boolean> {
  const limit = AbortSignal.timeout(answerMs);
  const socket = await connectLocalServer(dataDir, system, { signal: limit }).catch(
    () => undefined,
  );
  if (!socket) return false;
  const client = new ClientConnection({
    app: { name: "whaleshark-hold", version: serverApp.version },
    write: (bytes) => {
      if (!socket.destroyed) socket.write(bytes);
    },
    close: () => socket.destroy(),
  });
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
  socket.on("error", () => {});
  socket.on("close", () => client.streamClosed());
  limit.addEventListener("abort", () => client.close(), { once: true });
  client.open();
  try {
    await client.ready;
    const { entities } = await client.call("directory.subscribe", {});
    if (entities.some(({ kind, data }) => kind === "session" && sessionWorking(data))) return true;
    const { terminals } = await client.call("terminals.list", {});
    return terminals.some(runningJob);
  } catch {
    return false;
  } finally {
    client.close();
    socket.destroy();
  }
}

export function watchDesktop(
  input: Readable,
  needed: () => boolean,
  stop: () => void,
  clock: SessionClock,
) {
  let timer: unknown;
  let ended = false;
  let lastNeeded = 0;
  function check() {
    const now = clock.now();
    if (needed() || now < lastNeeded) lastNeeded = now;
    if (now - lastNeeded >= holdTimes.idleMs) return stop();
    timer = clock.setTimeout(check, holdTimes.checkMs);
  }
  function released() {
    if (ended) return;
    ended = true;
    lastNeeded = clock.now();
    timer = clock.setTimeout(check, holdTimes.checkMs);
  }
  input.once("end", released);
  input.once("error", released);
  input.once("close", released);
  if (input.destroyed || input.readableEnded) released();
  else input.resume();
  return () => {
    ended = true;
    clock.clearTimeout(timer);
    input.off("end", released);
    input.off("error", released);
    input.off("close", released);
  };
}

/** The newest hold names itself in a file, and an older one ends when it reads another name. */
export function claimHold(dataDir: string) {
  const path = join(dataDir, "hold");
  const name = `${process.pid}-${randomBytes(8).toString("hex")}`;
  const made = `${path}.${name}`;
  mkdirSync(dataDir, { recursive: true, mode: folderMode(dataDir) });
  writeFileSync(made, name, { mode: fileMode(made) });
  renameSync(made, path);
  const held = () => {
    try {
      return readFileSync(path, "utf8") === name;
    } catch {
      return false;
    }
  };
  return {
    held,
    release: () => {
      if (held()) rmSync(path, { force: true });
    },
  };
}

/** Resolves once `input` has ended and no agent has worked for `idleMs`, or a newer hold began. */
export async function hold(
  dataDir: string,
  input: Readable,
  works: () => Promise<boolean>,
  { checkMs, idleMs }: HoldTimes = holdTimes,
): Promise<void> {
  const claim = claimHold(dataDir);
  let open = true;
  const ended = () => {
    open = false;
  };
  input.once("end", ended);
  input.once("error", ended);
  input.once("close", ended);
  input.resume();
  let needed = performance.now();
  while (claim.held()) {
    if (open || (await works())) needed = performance.now();
    else if (performance.now() - needed >= idleMs) break;
    await setTimeout(checkMs);
  }
  claim.release();
}

export async function runHold(args: readonly string[]): Promise<void> {
  let given: string | undefined;
  try {
    given = parseArgs({
      args: [...args],
      options: { "data-dir": { type: "string" } },
      strict: true,
    }).values["data-dir"];
  } catch (error) {
    process.stderr.write(
      errorLine(`hold: ${(error as Error).message} (usage: hold [--data-dir <path>])`),
    );
    process.exitCode = exitCode.usage;
    return;
  }
  // The session that started it may hang up, and it goes on until no agent works.
  process.on("SIGHUP", () => {});
  const dataDir = resolveDataDir(given);
  await hold(dataDir, process.stdin, () => agentWorks(dataDir));
  process.exit(0);
}
