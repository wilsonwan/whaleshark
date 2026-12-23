import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { delimiter, isAbsolute } from "node:path";
import type { HubNotice, ParsedParams } from "@whaleshark/protocol";
import { isSystemError } from "../exit.ts";
import { hubTakeLine, hubTakeStates, readHubTakeLine, type HubTakeState } from "./program.ts";

/** How a computer reaches its hub, and the host keys it accepts there. */
export type Way = Omit<ParsedParams<"hub.join">, "hub">;

export type Delivery =
  | Exclude<HubTakeState, "invalid">
  | "refused"
  | "other-key"
  | "unreachable"
  | "no-program"
  | "failed";

type Address = Way["addresses"][number];

const runMs = 60_000;
const maxOutputBytes = 64 * 1024;
const hostAlias = "whaleshark-hub";

export const keyFile = "key";
export const knownHostsFile = "known_hosts";

export const knownHosts = ({ hostKeys }: Pick<Way, "hostKeys">): string =>
  hostKeys.map(({ type, encoded }) => `${hostAlias} ${type} ${encoded}\n`).join("");

/** `ssh` runs in the folder of the key, so that no path has to be quoted for it. */
function sshArguments(
  user: string,
  { address, port }: Address,
  word: string,
  aliveSeconds: number,
): string[] {
  const settings = [
    "BatchMode=yes",
    "CheckHostIP=no",
    "ClearAllForwardings=yes",
    "ConnectTimeout=10",
    "ControlPath=none",
    "GlobalKnownHostsFile=/dev/null",
    `HostKeyAlias=${hostAlias}`,
    "IdentitiesOnly=yes",
    "IdentityAgent=none",
    "PreferredAuthentications=publickey",
    `ServerAliveInterval=${aliveSeconds}`,
    "StrictHostKeyChecking=yes",
    "UpdateHostKeys=no",
    `UserKnownHostsFile=${knownHostsFile}`,
  ];
  return [
    ["-T", "-F", "/dev/null", "-i", keyFile, "-p", String(port), "-l", user],
    settings.flatMap((setting) => ["-o", setting]),
    ["--", address, word],
  ].flat();
}

interface StartOptions {
  signal?: AbortSignal;
  timeout?: number;
  /** How often `ssh` asks a quiet hub whether it is there. The third silence in a row ends it. */
  aliveSeconds?: number;
}

/** Starts the program of this computer's key on the hub, and asks it for `word`. */
export function startSsh(
  folder: string,
  user: string,
  address: Address,
  word: string,
  { signal, timeout, aliveSeconds = 10 }: StartOptions = {},
): ChildProcessWithoutNullStreams {
  const { env } = process;
  const path = (env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter);
  return spawn("ssh", sshArguments(user, address, word, aliveSeconds), {
    cwd: folder,
    env: { ...env, PATH: path, LC_ALL: "C" },
    stdio: ["pipe", "pipe", "pipe"],
    signal,
    killSignal: "SIGKILL",
    timeout,
  });
}

/** Why `ssh` ended without a word of the hub, by what it printed. */
export function readFailure(errors: string): "other-key" | "refused" | "unreachable" {
  if (/Host key verification failed|HOST IDENTIFICATION|host key type found/.test(errors))
    return "other-key";
  return /Permission denied/.test(errors) ? "refused" : "unreachable";
}

function run(folder: string, user: string, address: Address, input: string, signal: AbortSignal) {
  return new Promise<Delivery>((resolve) => {
    const child = startSsh(folder, user, address, "hub-take", { signal, timeout: runMs });
    let output = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output = (output + text).slice(-maxOutputBytes);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      errors = (errors + text).slice(-maxOutputBytes);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.once("error", (error) => {
      if (isSystemError(error) && error.code === "ENOENT") resolve("no-program");
    });
    child.once("close", (code) => {
      const state = readHubTakeLine(output);
      if (state) resolve(state === "invalid" ? "failed" : state);
      else resolve(code === 255 || code === null ? readFailure(errors) : "failed");
    });
  });
}

/** Why a line to the hub did not open. `old`: the hub does not know what it was asked for. */
export type NoLine = Exclude<Delivery, "taken"> | "old";

const openLine = Buffer.from(hubTakeLine("open"));

/**
 * Asks the hub for a word that keeps the connection, and sends `first`, because a hub of an earlier
 * version answers only once it has read a line. `opened` gets what came after the word `open`, and
 * `ended` why there was none.
 */
export function openLineToHub(
  { folder, user, address, word }: { folder: string; user: string; address: Address; word: string },
  first: string,
  events: { opened: (rest: Buffer) => void; ended: (why: NoLine | undefined) => void },
  { start = startSsh, ...options }: StartOptions & { start?: typeof startSsh },
): ChildProcessWithoutNullStreams {
  const child = start(folder, user, address, word, options);
  let noise: Buffer | undefined = Buffer.alloc(0);
  let errors = "";
  let why: NoLine | undefined;
  const read = (chunk: Buffer) => {
    if (!noise) return;
    noise = Buffer.concat([noise, chunk]);
    const at = noise.indexOf(openLine);
    if (at === 0 || noise[at - 1] === 0x0a) {
      const rest = noise.subarray(at + openLine.length);
      noise = undefined;
      child.stdout.off("data", read);
      events.opened(rest);
    } else if (noise.length > maxOutputBytes) child.kill("SIGKILL");
  };
  child.stdout.on("data", read);
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    errors = (errors + text).slice(-maxOutputBytes);
  });
  child.stdin.on("error", () => {});
  child.stdin.write(first);
  child.once("error", (error) => {
    if (isSystemError(error) && error.code === "ENOENT") why = "no-program";
  });
  child.once("close", () => {
    if (!noise) return events.ended(undefined);
    const state = readHubTakeLine(noise.toString("latin1"));
    const said = state === "invalid" ? "old" : state === "taken" ? "failed" : state;
    events.ended(why ?? said ?? readFailure(errors));
  });
  return child;
}

/** The more telling of two failures at two addresses comes first. */
export const telling: readonly string[] = ["no-program", "failed", "other-key", "unreachable"];

/**
 * Hands notices to the hub at the first address that answers with one of its keys, and moves that
 * address to the front of `way`.
 */
export async function deliver(
  folder: string,
  way: Way,
  notices: readonly HubNotice[],
  signal: AbortSignal,
): Promise<Delivery> {
  const input = `${JSON.stringify({ notices })}\n`;
  let failure: Delivery = "unreachable";
  for (const address of way.addresses) {
    const delivery = await run(folder, way.user, address, input, signal);
    signal.throwIfAborted();
    if (delivery === "refused" || hubTakeStates.some((state) => state === delivery)) {
      way.addresses = [address, ...way.addresses.filter((other) => other !== address)];
      return delivery;
    }
    if (telling.indexOf(delivery) < telling.indexOf(failure)) failure = delivery;
  }
  return failure;
}
