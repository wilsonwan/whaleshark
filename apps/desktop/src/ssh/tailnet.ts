import { linux, type Platform } from "../platform";
import { windowsMissingMessage, type OpenSshGate } from "./openssh";
import { isIPv4, isIPv6 } from "node:net";
import { sshHost } from "./entry";
import { runLimited, type Spawn } from "./run-limited";

export const describeTimeoutMs = 5_000;
export const describeMaxBytes = 64 * 1024;
export const tailscaleTimeoutMs = 5_000;
export const tailscaleMaxBytes = 1024 * 1024;

export const tailscaleOffMessage = "Tailscale is off on this computer. Turn it on and try again.";
export const tailscaleAddressMessage = (host: string) =>
  `${host} is a Tailscale address. Check that Tailscale is on for both computers.`;

function expandIPv6(address: string): number[] | undefined {
  const bare = address.split("%")[0] ?? address;
  if (!isIPv6(bare) || bare.includes(".")) return undefined;
  const [head = "", tail] = bare.split("::");
  const groups = (part: string) => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  const first = groups(head);
  if (tail === undefined) return first;
  const last = groups(tail);
  return [...first, ...Array.from({ length: 8 - first.length - last.length }, () => 0), ...last];
}

/** Tailscale's own ranges, 100.64.0.0/10 and fd7a:115c:a1e0::/48, and its DNS suffix. */
export function isTailnetHost(host: string): boolean {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIPv4(bare)) {
    const [a, b] = bare.split(".").map(Number);
    return a === 100 && b !== undefined && b >= 64 && b <= 127;
  }
  const groups = expandIPv6(bare);
  if (groups) return groups[0] === 0xfd7a && groups[1] === 0x115c && groups[2] === 0xa1e0;
  return bare.toLowerCase().replace(/\.$/, "").endsWith(".ts.net");
}

export function parseConfigView(output: string): {
  user?: string;
  hostname?: string;
  port?: number;
} {
  const view: { user?: string; hostname?: string; port?: number } = {};
  for (const line of output.split("\n")) {
    const space = line.indexOf(" ");
    if (space < 0) continue;
    const key = line.slice(0, space);
    const value = line.slice(space + 1).trim();
    if (key === "user" && view.user === undefined) view.user = value;
    else if (key === "hostname" && view.hostname === undefined) view.hostname = value;
    else if (key === "port" && view.port === undefined && /^\d{1,5}$/.test(value)) {
      view.port = Number(value);
    }
  }
  return view;
}

export interface HostTarget {
  host: string;
  port?: number;
  user?: string;
  ownKey?: boolean;
}

function configArguments(target: HostTarget): string[] {
  return [
    ...(target.ownKey ? ["-F", "none"] : []),
    "-G",
    ...(target.port === undefined ? [] : ["-p", String(target.port)]),
    ...(target.user === undefined ? [] : ["-l", target.user]),
    "--",
    sshHost(target.host),
  ];
}

export interface TailnetDeps {
  signal?: AbortSignal;
  platform?: Platform;
  gate?: Pick<OpenSshGate, "current">;
  env: NodeJS.ProcessEnv;
  extraArgs?: readonly string[];
  spawn?: Spawn;
}

export async function readConfig(target: HostTarget, deps: TailnetDeps) {
  const check = await deps.gate?.current();
  if (check && !check.ok) return { kind: "unavailable" as const, message: check.message };
  if (deps.platform?.sshMultiplexing === false && !check?.program)
    return { kind: "unavailable" as const, message: windowsMissingMessage };
  return runLimited(
    check?.program ?? "ssh",
    [...(deps.extraArgs ?? []), ...configArguments(target)],
    {
      timeoutMs: describeTimeoutMs,
      maxBytes: describeMaxBytes,
      env: deps.env,
      platform: deps.platform,
      spawn: deps.spawn,
      signal: deps.signal,
    },
  );
}

async function configuredHostname(
  target: HostTarget,
  deps: TailnetDeps,
): Promise<string | undefined> {
  const run = await readConfig(target, deps);
  return run.kind === "done" ? parseConfigView(run.output).hostname : undefined;
}

export async function tailnetHint(
  target: HostTarget,
  deps: TailnetDeps,
): Promise<string | undefined> {
  if (!isTailnetHost(target.host)) {
    const configured = await configuredHostname(target, deps);
    if (configured === undefined || !isTailnetHost(configured)) return undefined;
  }
  const platform = deps.platform ?? linux;
  const query = (program: string, signal?: AbortSignal) =>
    runLimited(program, ["status", "--json"], {
      timeoutMs: tailscaleTimeoutMs,
      maxBytes: tailscaleMaxBytes,
      env: deps.env,
      platform,
      spawn: deps.spawn,
      signal,
    });
  const status = platform.sshMultiplexing
    ? await query("tailscale", deps.signal)
    : await platform.search(
        deps.env,
        "tailscale",
        tailscaleTimeoutMs,
        deps.signal,
        query,
        deps.spawn,
      );
  if (status?.kind === "done") {
    const state = /"BackendState"\s*:\s*"([A-Za-z]*)"/.exec(status.output)?.[1];
    if (state === "Stopped" || state === "NeedsLogin") return tailscaleOffMessage;
  }
  return tailscaleAddressMessage(target.host);
}
