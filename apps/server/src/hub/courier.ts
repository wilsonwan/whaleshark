import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  maxFrameLength,
  type HubDeviceList,
  type DeviceReport,
  type HubNotice,
  type ParsedParams,
} from "@whaleshark/protocol";
import { execProgram } from "../program-exec.ts";
import { programs, type Programs } from "../program.ts";
import { sshEnvironment } from "../ssh-tools.ts";
import { isSystemError } from "../exit.ts";
import { lineCommand } from "./line-command.ts";
import {
  hubTakeLine,
  readHubDevices,
  readHubAddresses,
  readHubTakeLine,
  type HubTakeState,
} from "./program.ts";
import { SshErrors, type SshFailure } from "./ssh-errors.ts";

/** How a computer reaches its hub, and the host keys it accepts there. */
export type Way = Omit<ParsedParams<"hub.join">, "hub">;

export type Delivery = Exclude<HubTakeState, "invalid"> | SshFailure | "no-program" | "failed";

type Address = Way["addresses"][number];

/** The way with the folder that holds this computer's key for the hub. */
export interface WayToHub extends Pick<Way, "user" | "addresses"> {
  devices?: (list: HubDeviceList) => void;
  folder: string;
  /** Hears at which address the hub was. */
  worked?: ((address: Address) => void) | undefined;
  /** Hears where the hub says it can be reached now. */
  told?: ((addresses: Address[]) => void) | undefined;
}

const runMs = 60_000;
const maxOutputBytes = 64 * 1024;
const hostAlias = "whaleshark-hub";
/** How long each of several addresses gets, before all of them get the longer time. */
const quickSeconds = 3;
const patientSeconds = 10;

export const keyFile = "key";
export const knownHostsFile = "known_hosts";

export const knownHosts = ({ hostKeys }: Pick<Way, "hostKeys">): string =>
  hostKeys.map(({ type, encoded }) => `${hostAlias} ${type} ${encoded}\n`).join("");

/** `ssh` runs in the folder of the key, so that no path has to be quoted for it. */
function sshArguments(
  user: string,
  { address, port }: Address,
  command: string,
  aliveSeconds: number,
  connectSeconds: number,
): string[] {
  const settings = [
    "BatchMode=yes",
    "CheckHostIP=no",
    "ClearAllForwardings=yes",
    `ConnectTimeout=${connectSeconds}`,
    "ControlPath=none",
    "GlobalKnownHostsFile=/dev/null",
    `HostKeyAlias=${hostAlias}`,
    "IdentitiesOnly=yes",
    "IdentityAgent=none",
    "LogLevel=DEBUG1",
    "PreferredAuthentications=publickey",
    `ServerAliveInterval=${aliveSeconds}`,
    "StrictHostKeyChecking=yes",
    "UpdateHostKeys=no",
    `UserKnownHostsFile=${knownHostsFile}`,
  ];
  return [
    ["-T", "-F", "/dev/null", "-i", keyFile, "-p", String(port), "-l", user],
    settings.flatMap((setting) => ["-o", setting]),
    ["--", address, command],
  ].flat();
}

export function generateKey(folder: string, comment: string, system = programs) {
  const args = ["-q", "-t", "ed25519", "-N", "", "-C", comment, "-f", keyFile];
  return new Promise<void>((resolve, reject) => {
    const start = system.start("ssh-keygen", args, undefined, folder);
    execProgram(system, start, { cwd: folder, timeout: 60_000 }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

interface StartOptions {
  system?: Programs;
  signal?: AbortSignal;
  timeout?: number;
  /** How often `ssh` asks a quiet hub whether it is there. The third silence in a row ends it. */
  aliveSeconds?: number;
  connectSeconds?: number;
}

/** Runs `command` on the hub. The SSH server there gives it to the program of this computer's key. */
export function startSsh(
  folder: string,
  user: string,
  address: Address,
  command: string,
  {
    signal,
    timeout,
    aliveSeconds = 10,
    connectSeconds = patientSeconds,
    system = programs,
  }: StartOptions = {},
): ChildProcessWithoutNullStreams {
  const env = sshEnvironment(process.env, system);
  const args = sshArguments(user, address, command, aliveSeconds, connectSeconds);
  const start = system.start("ssh", args, env, folder);
  return spawn(start.command, start.args, {
    cwd: folder,
    env,
    ...start.options,
    stdio: ["pipe", "pipe", "pipe"],
    signal,
    killSignal: "SIGKILL",
    timeout,
  });
}

interface Question {
  way: WayToHub;
  address: Address;
  /** What the program of this computer's key is asked for. */
  word: string;
}

interface Talk {
  /** Gets the `ssh` to speak with, and another one when Tailscale SSH answers there. */
  started: (child: ChildProcessWithoutNullStreams) => void;
  ended: (failure: SshFailure | "no-program" | "failed", code: number | null) => void;
}

type AskOptions = StartOptions & { start?: typeof startSsh };

/**
 * Tailscale SSH would run the word as a command. So this ends such a connection at the greeting,
 * and begins it again with a command that runs the same program.
 */
function ask(question: Question, talk: Talk, options: AskOptions, command?: string): void {
  const { way, address, word } = question;
  const { start = startSsh, ...more } = options;
  let child;
  try {
    child = start(way.folder, way.user, address, command ?? word, more);
  } catch (error) {
    if (!(more.system ?? programs).windows) throw error;
    const missing = isSystemError(error) && error.code === "ENOENT";
    queueMicrotask(() => talk.ended(missing ? "no-program" : "failed", null));
    return;
  }
  const errors = new SshErrors();
  let isMissing = false;
  let startsAgain = false;
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    if (startsAgain) return;
    errors.push(text);
    startsAgain = errors.isTailscale && command === undefined;
    if (startsAgain || errors.isHeld) child.kill("SIGKILL");
  });
  child.stdin.on("error", () => {});
  child.once("error", (error) => {
    isMissing = isSystemError(error) && error.code === "ENOENT";
  });
  child.once("close", (code) => {
    if (!startsAgain || options.signal?.aborted)
      return talk.ended(isMissing ? "no-program" : errors.failure, code);
    try {
      const [, key = ""] = readFileSync(join(way.folder, `${keyFile}.pub`), "utf8").split(" ");
      ask(question, talk, options, lineCommand(key, word));
    } catch {
      talk.ended("failed", code);
    }
  });
  talk.started(child);
}

function run(
  way: WayToHub,
  address: Address,
  input: string,
  options: StartOptions,
): Promise<Delivery> {
  return new Promise((resolve) => {
    let output = "";
    const started = (child: ChildProcessWithoutNullStreams) => {
      child.stdout.setEncoding("utf8").on("data", (text: string) => {
        output = (output + text).slice(way.devices ? -maxFrameLength : -maxOutputBytes);
      });
      child.stdin.end(input);
    };
    const ended: Talk["ended"] = (failure, code) => {
      const state = readHubTakeLine(output);
      const addresses = state === "taken" ? readHubAddresses(output) : undefined;
      if (addresses) way.told?.(addresses);
      if (state === "taken" && way.devices) {
        const list = readHubDevices(output);
        if (list) way.devices(list);
      }
      if (state) resolve(state === "invalid" ? "failed" : state);
      else resolve(code === 255 || code === null ? failure : "failed");
    };
    ask({ way, address, word: "hub-take" }, { started, ended }, { ...options, timeout: runMs });
  });
}

/** Why a line to the hub did not open. `old`: the hub does not know what it was asked for. */
export type NoLine = Exclude<Delivery, "taken"> | "old";

const openLine = Buffer.from(hubTakeLine("open"));

interface LineEvents {
  opened: (child: ChildProcessWithoutNullStreams, rest: Buffer) => void;
  ended: (why: NoLine | undefined) => void;
}

/**
 * Asks the hub for a word that keeps the connection, and sends `first`, because a hub of an earlier
 * version answers only once it has read a line. `opened` gets what came after the word `open`, and
 * `ended` why there was none. The signal in `options` ends it.
 */
export function openLineToHub(
  question: Question,
  first: string,
  { opened, ended }: LineEvents,
  options: AskOptions & { signal: AbortSignal },
): void {
  let noise: Buffer | undefined = Buffer.alloc(0);
  const started = (child: ChildProcessWithoutNullStreams) => {
    noise = Buffer.alloc(0);
    const read = (chunk: Buffer) => {
      if (!noise) return;
      noise = Buffer.concat([noise, chunk]);
      const at = noise.indexOf(openLine);
      if (at === 0 || noise[at - 1] === 0x0a) {
        const rest = noise.subarray(at + openLine.length);
        noise = undefined;
        child.stdout.off("data", read);
        question.way.worked?.(question.address);
        opened(child, rest);
      } else if (noise.length > maxOutputBytes) child.kill("SIGKILL");
    };
    child.stdout.on("data", read);
    child.stdin.write(first);
  };
  const end: Talk["ended"] = (failure) => {
    if (!noise) return ended(undefined);
    const state = readHubTakeLine(noise.toString("latin1"));
    const said = state === "invalid" ? "old" : state === "taken" ? "failed" : state;
    ended(failure === "no-program" ? failure : (said ?? failure));
  };
  ask(question, { started, ended: end }, options);
}

/** Failures that another address may not have. The more telling of two comes first. */
const telling: readonly string[] = [
  "no-program",
  "failed",
  "other-key",
  "tailscale-check",
  "tailscale-refused",
  "blocked",
  "unreachable",
] satisfies NoLine[];

/** How the tries at the addresses of the hub ended. */
export interface Tried<S extends string> {
  state: S | "unreachable";
  /** Nothing answered at another address, where the hub may be when it is back. */
  mayPass: boolean;
}

/**
 * Tries the addresses of the hub in turn until one gives an answer, or a line that was open ends.
 * None of them holds up the others for long.
 */
export async function atEachAddress<S extends string>(
  { addresses }: Pick<Way, "addresses">,
  attempt: (address: Address, connectSeconds: number) => Promise<{ state: S; wasOpen?: boolean }>,
  signal: AbortSignal,
): Promise<Tried<S>> {
  let failure: S | "unreachable" = "unreachable";
  let left = addresses;
  for (const seconds of addresses.length > 1 ? [quickSeconds, patientSeconds] : [patientSeconds]) {
    const silent: Address[] = [];
    for (const address of left) {
      const { state, wasOpen } = await attempt(address, seconds);
      if (signal.aborted || wasOpen || !telling.includes(state)) return { state, mayPass: false };
      if (state === "unreachable") silent.push(address);
      if (telling.indexOf(state) < telling.indexOf(failure)) failure = state;
    }
    left = silent;
  }
  return { state: failure, mayPass: left.length > 0 };
}

/** Hands notices to the hub at the first address that answers with one of its keys. */
export async function deliver(
  way: WayToHub,
  notices: readonly HubNotice[],
  signal: AbortSignal,
  devices?: DeviceReport,
): Promise<Delivery> {
  const input = `${JSON.stringify({ notices, devices })}\n`;
  const { state: delivery } = await atEachAddress(
    way,
    async (address, connectSeconds) => {
      const state = await run(way, address, input, { signal, connectSeconds });
      if (!telling.includes(state) && !signal.aborted) way.worked?.(address);
      return { state };
    },
    signal,
  );
  signal.throwIfAborted();
  return delivery;
}
