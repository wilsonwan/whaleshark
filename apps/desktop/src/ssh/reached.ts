import { linux } from "../platform";
import type { HostKey } from "@whaleshark/protocol";
import type { MachineEntry } from "./entry";
import { runLimited } from "./run-limited";
import { parseConfigView, readConfig, type TailnetDeps } from "./tailnet";

const scanTimeoutMs = 10_000;
const scanMaxBytes = 64 * 1024;
const maxKeys = 8;

/** Where this computer reaches a machine over SSH, and the host keys it is shown there. */
export interface Reached {
  host: string;
  port: number;
  keys: HostKey[];
}

/** The host keys that this computer is shown at an address. Empty when nothing answers there. */
export async function shownKeys(
  { hostname, port }: { hostname: string; port: number },
  deps: TailnetDeps,
): Promise<HostKey[]> {
  const platform = deps.platform ?? linux;
  const ssh = (await deps.gate?.current()) ?? { ok: true };
  const program = ("program" in ssh && ssh.program) || "ssh";
  const scan = await runLimited(
    program.replace(/ssh(\.exe)?$/i, "ssh-keyscan$1"),
    ["-T", "5", "-p", String(port), "-t", "ed25519,ecdsa,rsa", hostname],
    {
      timeoutMs: scanTimeoutMs,
      maxBytes: scanMaxBytes,
      env: deps.env,
      platform,
      spawn: deps.spawn,
      signal: deps.signal,
      stdout: "lines",
    },
  );
  if (scan.kind !== "done") return [];
  const keys = scan.output.split("\n").flatMap((line) => {
    const [, type, encoded] = /^[^#\s]\S* (\S{1,32}) ([A-Za-z0-9+/=]{1,1368})\s*$/.exec(line) ?? [];
    return type && encoded ? [{ type, encoded }] : [];
  });
  return keys.slice(0, maxKeys);
}

/** Undefined when another computer is in between, or when nothing answers there. */
export async function reachedMachine(
  entry: Pick<MachineEntry, "host" | "user" | "port">,
  deps: TailnetDeps,
): Promise<Reached | undefined> {
  const run = await readConfig(entry, deps);
  if (run.kind !== "done" || run.exitCode !== 0) return undefined;
  if (/^proxy(?:command|jump) (?!none$)/im.test(run.output)) return undefined;
  const { hostname, port } = parseConfigView(run.output);
  if (hostname === undefined || port === undefined) return undefined;
  const keys = await shownKeys({ hostname, port }, deps);
  return keys.length ? { host: hostname, port, keys } : undefined;
}
