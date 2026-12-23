import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { delimiter, isAbsolute } from "node:path";
import type { HubNotice, ParsedParams } from "@whaleshark/protocol";
import { isSystemError } from "../exit.ts";
import { hubTakeStates, readHubTakeLine, type HubTakeState } from "./program.ts";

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
function sshArguments(user: string, { address, port }: Address, word: string): string[] {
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
    "ServerAliveInterval=10",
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

/** Starts the program of this computer's key on the hub, and asks it for `word`. */
export function startSsh(
  folder: string,
  user: string,
  address: Address,
  word: string,
  { signal, timeout }: { signal?: AbortSignal; timeout?: number } = {},
): ChildProcessWithoutNullStreams {
  const { env } = process;
  const path = (env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter);
  return spawn("ssh", sshArguments(user, address, word), {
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
