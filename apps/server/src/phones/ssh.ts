import { fileMode } from "../private-files.ts";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, isIP, isIPv6 } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { phoneSshPort } from "@whaleshark/protocol";
import { isSystemError } from "../exit.ts";
import { execProgram } from "../program-exec.ts";
import { programs } from "../program.ts";
import { sshEnvironment } from "../ssh-tools.ts";
import { candidates, routes, tailscaleSshKeys } from "./addresses.ts";
import { hostKeys, validKey, type Key, type Reachable } from "./code.ts";
import { KeptAnswers } from "./kept-answers.ts";

const greetingMs = 1500;
const maxListeners = 32;
const scanMs = 10_000;
const probeMs = 10_000;
const tailscaleMs = 5_000;
/**
 * OpenSSH from version 9.8 holds each connection without a sign-in against its address, for 1 second
 * or for 5 after a key was offered, and takes no more from 15 seconds on. One look at a server costs
 * about 10, so looks that follow each other share their answers for longer than that.
 */
const keptMs = 30_000;
/** Short, because a person repairs it and tries again. */
const keptRefusalMs = 5_000;

export interface Endpoint {
  available?: () => boolean;
  host: string;
  port: number;
}

export interface SshServer extends Endpoint {
  /** What it said first, without `SSH-2.0-`. */
  software: string;
}

/**
 * Whether the SSH server would take a key: `blocked` when it takes no connection from this computer
 * for now, and `unknown` when there was no way to ask.
 */
export type KeyCheck = "accepted" | "refused" | "no-keys" | "blocked" | "unknown";

type Scan = (endpoint: Endpoint, signal: AbortSignal) => Promise<Key[] | "missing">;

/** What a pairing asks of the computer's SSH server and network. */
export interface Ssh {
  /** `blocked`: one answers, and takes no connection from this computer for now. */
  find(port: number | undefined, signal: AbortSignal): Promise<SshServer | "blocked" | undefined>;
  scan: Scan;
  /** The computer's addresses that a phone may reach, best first, with what answers there. */
  reachable(port: number, signal: AbortSignal): Promise<Reachable[]>;
  /** Whether it takes the keys that Whaleshark adds for `user`, seen with the one in `line`. */
  accepts(
    server: SshServer,
    keys: readonly Key[],
    user: string,
    line: string,
    signal: AbortSignal,
  ): Promise<KeyCheck>;
  /** The time as `expiry-time` of this SSH server's version reads it. */
  expiry(server: SshServer, time: number): Promise<string>;
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Undefined when the program is missing. Relative entries of the PATH are not searched. */
export function runTool(
  name: string,
  args: readonly string[],
  {
    timeoutMs,
    signal,
    env = process.env,
  }: { timeoutMs: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv },
  system = programs,
): Promise<Run | undefined> {
  const environment = sshEnvironment(env, system);
  return new Promise((resolve) => {
    let start;
    try {
      start = system.start(name, args, environment);
    } catch (error) {
      if (isSystemError(error) && error.code === "ENOENT") return resolve(undefined);
      return resolve({ code: null, stdout: "", stderr: "" });
    }
    execProgram(
      system,
      start,
      {
        env: environment,
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        signal,
      },
      (error, stdout, stderr) => {
        if (error?.code === "ENOENT") return resolve(undefined);
        const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

function address(hex: string): string {
  if (hex.length === 8)
    return (hex.match(/../g) ?? [])
      .map((byte) => parseInt(byte, 16))
      .reverse()
      .join(".");
  const words = (hex.match(/.{8}/g) ?? []).map((word) => word.match(/../g)!.reverse().join(""));
  return words.join("").match(/.{4}/g)!.join(":").toLowerCase();
}

/** The TCP sockets that root listens on, from `/proc/net/tcp` and `/proc/net/tcp6`. */
export function rootListeners(table: string): Endpoint[] {
  const found: Endpoint[] = [];
  for (const line of table.split("\n")) {
    const [, local = "", , state, , , , uid] = line.trim().split(/\s+/);
    const match = /^([0-9A-F]{8}|[0-9A-F]{32}):([0-9A-F]{4})$/.exec(local);
    if (!match || state !== "0A" || uid !== "0") continue;
    const host = address(match[1]!);
    const anywhere = /^[0.:]+$/.test(host);
    found.push({ host: anywhere ? "127.0.0.1" : host, port: parseInt(match[2]!, 16) });
  }
  return found;
}

async function listeners(): Promise<Endpoint[]> {
  const tables = await Promise.all(
    ["/proc/net/tcp", "/proc/net/tcp6"].map((file) => readFile(file, "utf8").catch(() => "")),
  );
  return tables.flatMap(rootListeners);
}

/** What OpenSSH says from version 9.8 to an address with too many connections that did not sign in. */
const blocked = "Not allowed at this time";

/** The software of the SSH server there, or `blocked`. */
export function greeting(
  { host, port }: Endpoint,
  signal: AbortSignal,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let text = "";
    const socket = connect({ host, port, signal });
    const done = (software?: string) => {
      socket.destroy();
      resolve(software);
    };
    socket.setTimeout(greetingMs, () => done());
    socket.on("error", () => done());
    socket.on("close", () => done());
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("latin1");
      const match = /^SSH-2\.0-([^\r\n]*)[\r\n]/m.exec(text);
      if (match) done(match[1]);
      else if (text.startsWith(blocked)) done(blocked);
      else if (blocked.startsWith(text)) return;
      else if (text.length > 1024 || !"SSH-".startsWith(text.slice(0, 4))) done();
    });
  });
}

async function find(port: number | undefined, signal: AbortSignal) {
  const listening = await listeners();
  const all = [
    { host: "127.0.0.1", port: port ?? 22 },
    ...listening.filter((endpoint) => port === undefined || endpoint.port === port),
  ];
  const asked = [...new Map(all.map((one) => [`${one.host} ${one.port}`, one])).values()].slice(
    0,
    maxListeners,
  );
  const answers = await Promise.all(
    asked.map(async (endpoint) => ({ ...endpoint, software: await greeting(endpoint, signal) })),
  );
  const answering = answers.filter((answer): answer is SshServer => answer.software !== undefined);
  const server = answering.find(({ software }) => software !== blocked);
  return server ?? (answering.length ? ("blocked" as const) : undefined);
}

async function scan({ host, port }: Endpoint, signal: AbortSignal) {
  const run = await runTool(
    "ssh-keyscan",
    ["-T", "5", "-p", String(port), "-t", "ed25519,ecdsa,rsa", host],
    { timeoutMs: scanMs, signal },
  );
  return run ? hostKeys(run.stdout, host, port) : ("missing" as const);
}

async function reachable(scan: Scan, port: number, signal: AbortSignal): Promise<Reachable[]> {
  const status = await runTool("tailscale", ["status", "--json", "--peers=false"], {
    timeoutMs: tailscaleMs,
    signal,
  });
  const tailscale = status?.code === 0 ? status.stdout : "";
  // Tailscale SSH takes port 22 of the tailnet address before the computer's own SSH server.
  const tailnetKeys = port === 22 ? parsedKeys(tailscaleSshKeys(tailscale)) : [];
  const found = await Promise.all(
    candidates(networkInterfaces(), routes(), tailscale).map(async ({ address: host, tailnet }) => {
      if (tailnet && tailnetKeys.length) return { address: host, port, tailnet, keys: tailnetKeys };
      const keys = await scan({ host, port }, signal);
      return { address: host, port, tailnet, keys: keys === "missing" ? [] : keys };
    }),
  );
  return found.filter(({ keys }) => keys.length > 0);
}

function parsedKeys(lines: readonly string[]): Key[] {
  const keys = lines.map((line) => {
    const [type = "", encoded = ""] = line.split(" ");
    return { type, encoded };
  });
  return keys
    .filter(validKey)
    .sort((a, b) => Number(b.type === "ssh-ed25519") - Number(a.type === "ssh-ed25519"));
}

async function accepts(
  { host, port }: SshServer,
  keys: readonly Key[],
  user: string,
  line: string,
  signal: AbortSignal,
): Promise<KeyCheck> {
  const folder = await mkdtemp(join(tmpdir(), "whaleshark-ssh-"));
  try {
    const known = join(folder, "known_hosts");
    const publicHalf = join(folder, "once.pub");
    const name = port === 22 ? host : `[${host}]:${port}`;
    await writeFile(known, keys.map((key) => `${name} ${key.type} ${key.encoded}\n`).join(""));
    await writeFile(publicHalf, `${line.slice(line.indexOf(" ssh-ed25519 ") + 1)}\n`, {
      mode: fileMode(publicHalf),
    });
    const settings = [
      "BatchMode=yes",
      "ConnectTimeout=5",
      "ControlPath=none",
      "GlobalKnownHostsFile=/dev/null",
      "IdentitiesOnly=yes",
      "IdentityAgent=none",
      "PreferredAuthentications=publickey",
      "StrictHostKeyChecking=yes",
      `UserKnownHostsFile=${known}`,
    ];
    const run = await runTool(
      "ssh",
      [
        ["-v", "-F", "/dev/null", "-i", publicHalf, "-p", String(port), "-l", user],
        settings.flatMap((setting) => ["-o", setting]),
        ["--", host, "true"],
      ].flat(),
      { timeoutMs: probeMs, signal },
    );
    return run ? keyCheck(run.stderr) : "unknown";
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Reads the answer to an offered public key from what `ssh -v` printed. */
export function keyCheck(output: string): KeyCheck {
  if (/^debug1: Server accepts key: /m.test(output)) return "accepted";
  const methods = /^debug1: Authentications that can continue: (.*)$/m.exec(output)?.[1];
  if (methods === undefined) return output.includes(`: ${blocked}`) ? "blocked" : "unknown";
  return methods.trim().split(",").includes("publickey") ? "refused" : "no-keys";
}

async function expiry({ software }: SshServer, time: number) {
  const [, major, minor] = /^OpenSSH_(\d+)\.(\d+)/.exec(software) ?? [];
  // OpenSSH reads a time in UTC from version 9.1, and only in its own time zone before.
  if (Number(major) > 9 || (Number(major) === 9 && Number(minor) >= 1))
    return `${new Date(time).toISOString().replace(/\D/g, "").slice(0, 14)}Z`;
  const { TZ: _, ...env } = process.env;
  const run = await runTool("date", ["-d", `@${Math.floor(time / 1000)}`, "+%Y%m%d%H%M%S"], {
    timeoutMs: 2000,
    env,
  });
  const local = run?.stdout.trim() ?? "";
  if (!/^\d{14}$/.test(local)) throw new Error("The time of this computer could not be read");
  return local;
}

interface SystemSshOptions {
  /** A time in milliseconds that never goes back. */
  now?: () => number;
  /**
   * The port of an SSH server that can come back at any time with another host key, so that no
   * answer of it is kept. The one that Whaleshark sets up for phones starts anew for each
   * connection, and OpenSSH holds nothing against an address then.
   */
  unkeptPort?: number;
}

/** The SSH programs and the network of this computer. */
export function createSystemSsh({
  now = () => performance.now(),
  unkeptPort = phoneSshPort,
}: SystemSshOptions = {}): Ssh {
  const keepMs = ({ port }: Pick<Endpoint, "port">, ms: number) => (port === unkeptPort ? 0 : ms);
  const servers = new KeptAnswers<Awaited<ReturnType<Ssh["find"]>>>(now);
  const keys = new KeptAnswers<Awaited<ReturnType<Scan>>>(now);
  const checks = new KeptAnswers<KeyCheck>(now);
  const keptScan: Scan = (endpoint, signal) =>
    keys.get(
      `${endpoint.host} ${endpoint.port}`,
      () => scan(endpoint, signal),
      (found) => (found === "missing" || !found.length ? 0 : keepMs(endpoint, keptMs)),
    );
  return {
    find: (port, signal) =>
      servers.get(
        String(port),
        () => find(port, signal),
        (server) => (typeof server === "object" ? keepMs(server, keptMs) : 0),
      ),
    scan: keptScan,
    reachable: (port, signal) => reachable(keptScan, port, signal),
    accepts: (server, own, user, line, signal) =>
      checks.get(
        `${server.host} ${server.port} ${user}`,
        () => accepts(server, own, user, line, signal),
        (check) => {
          if (check === "accepted") return keepMs(server, keptMs);
          return check === "refused" || check === "no-keys" ? keepMs(server, keptRefusalMs) : 0;
        },
      ),
    expiry,
  };
}

export const systemSsh = createSystemSsh();

/** An address a client gave, without the brackets of an IPv6 address. */
export function bareHost(host: string): string {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return isIPv6(bare) || isIP(bare) || !host.startsWith("[") ? bare : host;
}
