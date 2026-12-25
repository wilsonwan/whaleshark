import { lookup as dnsLookup } from "node:dns/promises";
import { isIP, Socket } from "node:net";
import type { OpenSshCheck } from "./openssh";
import type { MachineEntry } from "./entry";
import { parseConfigView, readConfig, type TailnetDeps } from "./tailnet";
import { wayKind, type LearnedWay } from "../../../../packages/ways/src/ways";

export const checkSteps = ["ssh", "address", "port"] as const;
export type CheckStep = (typeof checkSteps)[number];

/**
 * One step of a connection check. `detail` is said to a person, and holds no key, password or
 * text the remote side printed.
 */
export type StepResult =
  | { outcome: "passed"; detail: string }
  | { outcome: "failed"; detail: string; advice: string }
  | { outcome: "skipped"; detail: string };

export const stepLimitMs = 5000;

export interface CheckDeps {
  openssh: () => Promise<OpenSshCheck>;
  /** Where `ssh` goes for the entry, or why that cannot be read. */
  target: (entry: MachineEntry) => Promise<Target | string>;
  lookup?: (host: string) => Promise<unknown>;
  connect?: (
    host: string,
    port: number,
    limitMs: number,
  ) => Promise<"open" | "refused" | "timeout" | "other">;
  /** The addresses that the server told, which are tried too. */
  ways?: readonly LearnedWay[];
  /** Whether the computer of the connection is the one that answers there. */
  answers?: (way: LearnedWay) => Promise<boolean>;
}

export interface Target {
  hostname: string;
  port: number;
  proxy: boolean;
}

function withLimit<T>(work: Promise<T>, limitMs: number, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(late), limitMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

const unreadable = "The SSH configuration for this host could not be read.";

/** The target in the output of `ssh -G`, and whether a proxy stands between. */
export function targetFromConfig(output: string): Target | string {
  const { hostname, port } = parseConfigView(output);
  if (!hostname || !port) return unreadable;
  const proxy = output
    .split("\n")
    .some((line) => /^(?:proxyjump|proxycommand) (?!none$)/.test(line.trim()));
  return { hostname, port, proxy };
}

/** Reads the target with `ssh -G`. */
export function configTarget(config: TailnetDeps) {
  return async (entry: MachineEntry): Promise<Target | string> => {
    const run = await readConfig(entry, config);
    return run.kind === "done" ? targetFromConfig(run.output) : unreadable;
  };
}

export function tcpConnect(
  host: string,
  port: number,
  limitMs: number,
): Promise<"open" | "refused" | "timeout" | "other"> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const done = (result: "open" | "refused" | "timeout" | "other") => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(limitMs, () => done("timeout"));
    socket.once("connect", () => done("open"));
    socket.once("error", (error: NodeJS.ErrnoException) =>
      done(
        error.code === "ECONNREFUSED"
          ? "refused"
          : error.code === "ETIMEDOUT"
            ? "timeout"
            : "other",
      ),
    );
    socket.connect(port, host);
  });
}

const shownWay = ({ address, port }: LearnedWay) =>
  `${wayKind(address) === "tailnet" ? "Tailscale" : "Local network"} (${address}${port === 22 ? "" : ` port ${port}`})`;

/** Runs one step of the check of an SSH connection, on this computer only. */
export async function checkStep(
  entry: MachineEntry,
  step: CheckStep,
  deps: CheckDeps,
): Promise<StepResult> {
  const { ways = [], answers = async () => false } = deps;
  if (!ways.length || step === "ssh") return checkTyped(entry, step, deps);
  if (step === "address") {
    const found = await checkTyped(entry, step, deps);
    return found.outcome === "failed"
      ? { outcome: "skipped", detail: `${found.detail} The other ways are tried next.` }
      : found;
  }
  const [typed, ...others] = await Promise.all([
    checkTyped(entry, step, deps),
    ...ways.map(async (way) => ((await answers(way)) ? "answers." : "does not answer.")),
  ]);
  const detail = [typed.detail, ...ways.map((way, index) => `${shownWay(way)} ${others[index]}`)];
  if (typed.outcome !== "failed" || !others.includes("answers."))
    return { ...typed, detail: detail.join("\n") };
  return { outcome: "passed", detail: detail.join("\n") };
}

async function checkTyped(
  entry: MachineEntry,
  step: CheckStep,
  deps: CheckDeps,
): Promise<StepResult> {
  if (step === "ssh") {
    const openssh = await deps.openssh();
    return openssh.ok
      ? { outcome: "passed", detail: "OpenSSH is installed on this computer." }
      : {
          outcome: "failed",
          detail: openssh.message,
          advice: "Install OpenSSH 8.4 or newer on this computer, then try again.",
        };
  }
  const target = await deps.target(entry);
  if (typeof target === "string")
    return {
      outcome: "failed",
      detail: target,
      advice: "Check the host in Settings, Connections, and your SSH configuration.",
    };
  if (target.proxy)
    return {
      outcome: "skipped",
      detail: `${entry.host} is reached through a proxy, so this computer does not look it up itself.`,
    };
  if (step === "address") {
    if (isIP(target.hostname))
      return { outcome: "passed", detail: `${target.hostname} is an address.` };
    const found = await withLimit(
      (deps.lookup ?? dnsLookup)(target.hostname).then(
        () => true,
        () => false,
      ),
      stepLimitMs,
      false,
    );
    return found
      ? { outcome: "passed", detail: `Found ${target.hostname}.` }
      : {
          outcome: "failed",
          detail: `Cannot find ${target.hostname}.`,
          advice:
            "Check the spelling of the host, and that this computer is on the same network or VPN.",
        };
  }
  const reach = await (deps.connect ?? tcpConnect)(target.hostname, target.port, stepLimitMs);
  switch (reach) {
    case "open":
      return {
        outcome: "passed",
        detail: `${target.hostname} answers on port ${target.port}.`,
      };
    case "refused":
      return {
        outcome: "failed",
        detail: `${target.hostname} refuses connections on port ${target.port}.`,
        advice: "Check that the SSH server is running there, and that the port is right.",
      };
    default:
      return {
        outcome: "failed",
        detail: `No answer from ${target.hostname} on port ${target.port}.`,
        advice: "Check that the computer is on, and that no firewall blocks SSH.",
      };
  }
}
