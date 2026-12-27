import { linux, type Platform } from "../platform";
import type { ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import type { AttemptKind, CarrierEvents, OpenCarrier } from "../server-connection";
import { tailscaleOffMessage } from "./tailnet";
import type { FailureOutcome } from "../server-state";
import type { AskpassServer, Lead, SignIn } from "./askpass-server";
import { sshArguments, sshSpawnOptions, type Trust } from "./command";
import type { ControlPathResult } from "./private-folder";
import type { MachineEntry } from "./entry";
import { classifyFailure, notTheListedOne, sshFailedExit, usageExit } from "./failure";
import type { HubWays } from "./hub-ways";
import { KeptSignIn } from "./kept-sign-in";
import { sameHostKey, type KnownKeys } from "./known-keys";
import { opensshMissingMessage, windowsMissingMessage, type OpenSshCheck } from "./openssh";
import type { Spawn } from "./run-limited";
import { Race, type AttemptRun, type RunOptions } from "./race";
import type { Printed, Transport } from "./transport";
import {
  sameWay,
  wayKey,
  wayName,
  type AcceptsWay,
  type PlacedWay,
} from "../../../../packages/ways/src/ways";

const statusPrefix = "WHALESHARK-ATTACH ";
/** A machine's login script can print before the status line. */
export const maxBytesBeforeStatus = 64 * 1024;
export const maxStatusLineBytes = 128;
export const statusDeadlineMs = 30_000;
export const maxStderrBytes = 16 * 1024;
/** A computer that the hub leads to may take this long to answer at its address before that. */
export const directSeconds = 4;
/** An address that the server told, and that the computer may have left since. */
const learnedSeconds = 8;
const killAfterMs = 2_000;
const drainAfterExitMs = 2_000;

const marker = Buffer.from(statusPrefix);
const errorCode = /^[A-Z0-9_]{1,32}$/;

export type StatusScan =
  | { kind: "more" }
  | { kind: "line"; text: string; rest: Buffer }
  | { kind: "too-much-output" }
  | { kind: "line-too-long" };

class StatusReader {
  #buffer: Buffer = Buffer.alloc(0);
  #discarded = 0;

  push(chunk: Uint8Array): StatusScan {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const at = this.#buffer.indexOf(marker);
    if (at < 0) {
      const possibleMarkerBytes = Math.min(this.#buffer.length, marker.length - 1);
      this.#discarded += this.#buffer.length - possibleMarkerBytes;
      this.#buffer = this.#buffer.subarray(this.#buffer.length - possibleMarkerBytes);
      return this.#discarded > maxBytesBeforeStatus
        ? { kind: "too-much-output" }
        : { kind: "more" };
    }
    if (this.#discarded + at > maxBytesBeforeStatus) return { kind: "too-much-output" };
    const end = this.#buffer.indexOf(0x0a, at);
    const lineLength = (end < 0 ? this.#buffer.length : end) - at;
    if (lineLength > maxStatusLineBytes) return { kind: "line-too-long" };
    if (end < 0) {
      this.#discarded += at;
      this.#buffer = this.#buffer.subarray(at);
      return { kind: "more" };
    }
    return {
      kind: "line",
      text: this.#buffer.subarray(at, end).toString("utf8"),
      rest: this.#buffer.subarray(end + 1),
    };
  }
}

export type Status =
  | { kind: "ok" }
  | { kind: "not-running" }
  | { kind: "not-installed" }
  | { kind: "no-systemd" }
  | { kind: "unusable"; code?: string }
  | { kind: "unknown" };

function parseStatus(line: string): Status {
  const reason = line.startsWith(`${statusPrefix}1 `) ? line.slice(statusPrefix.length + 2) : "";
  if (
    reason === "ok" ||
    reason === "not-running" ||
    reason === "not-installed" ||
    reason === "no-systemd"
  ) {
    return { kind: reason };
  }
  if (reason.startsWith("unusable ") && reason.length > "unusable ".length) {
    const code = reason.slice("unusable ".length);
    return errorCode.test(code) ? { kind: "unusable", code } : { kind: "unusable" };
  }
  return { kind: "unknown" };
}

export class BannerReader {
  #line = Buffer.alloc(1024);
  #length = 0;

  *push(chunk: Buffer): Generator<string> {
    for (const byte of chunk) {
      if (byte !== 10) {
        if (this.#length < this.#line.length) this.#line[this.#length] = byte;
        this.#length++;
        continue;
      }
      const length = this.#length;
      this.#length = 0;
      if (length > this.#line.length) continue;
      const line = this.#line.toString("utf8", 0, length).replace(/\r$/, "");
      for (const word of line.split(/[ \t]+/)) {
        if (
          Buffer.byteLength(word) <= 512 &&
          /^https:\/\/login\.tailscale\.com(?:[/?#]|$)/.test(word) &&
          !/[\\\p{Cc}\s\uFFFD]/u.test(word) &&
          URL.canParse(word)
        )
          yield word;
      }
    }
  }
}

export interface CarrierDeps {
  platform?: Platform;
  live?: () => boolean;
  trackForward?: (child: ChildProcess) => Promise<void>;
  entry: () => Pick<MachineEntry, "id" | "name">;
  transport: Transport;
  log: (line: string) => void;
}

export interface SshCarrierDeps extends Omit<CarrierDeps, "transport"> {
  prompts?: AskpassServer;
  entry: () => MachineEntry;
  openssh: () => Promise<OpenSshCheck>;
  control: (id: string) => ControlPathResult | { ok: true; path: undefined };
  hint: (entry: MachineEntry) => Promise<string | undefined>;
  spawn: Spawn;
  /** A program that replaces itself with the command it is given, so the child is `ssh` itself. */
  launcher?: () => Promise<readonly string[]>;
  env: NodeJS.ProcessEnv;
  extraArgs?: readonly string[];
  home?: string;
  /** For an entry with its own host keys. */
  trust?: (entry: MachineEntry) => Trust;
  knownKeys?: KnownKeys;
  /** For an address that the server told. Without it, only the way of the connection is used. */
  trustWays?: (entry: Pick<MachineEntry, "id" | "hostKeys" | "ownKey">) => Trust;
  acceptsWay?: AcceptsWay;
  hubWays?: Pick<HubWays, "leadsTo" | "open" | "ledTo">;
}

export function controlFor(deps: SshCarrierDeps, id: string) {
  return deps.platform?.sshMultiplexing === false
    ? { ok: true as const, path: undefined }
    : deps.control(id);
}
export async function launcherFor(deps: SshCarrierDeps) {
  return deps.platform?.sshMultiplexing === false ? [] : (deps.launcher?.() ?? []);
}

const slotId = (id: string, way: PlacedWay | undefined) => (way ? `${id}-${way.slot}` : id);

export interface SshTransport extends Transport {
  /** Names the control socket of the `ssh` that connected last. */
  controlId(id: string): string;
}

export function sshTransport(deps: SshCarrierDeps): SshTransport {
  const windows = deps.platform?.sshMultiplexing === false;
  const { prompts } = deps;
  const pinned = ({ hostKeys, name }: MachineEntry) => (hostKeys ? name : undefined);
  const refuse = (classification: string, message: string) => ({
    ok: false as const,
    classification,
    outcome: { state: "unavailable" as const, message },
  });
  const classify = ({ stderr }: Printed, code: number | null) => {
    const entry = deps.entry();
    return classifyFailure(stderr.toString("utf8"), code, entry.host, pinned(entry));
  };
  const hasHub = () => deps.hubWays?.leadsTo(deps.entry().serverId) === true;
  /** By the last attempt. A setup command beside no link takes the same way. */
  let isThroughHub = false;
  /** The hub said that it leads there, and then it did not. */
  let isHubInDoubt = false;
  /** The address had little time to answer, although the hub was not connected yet. */
  let hasHurried = false;
  /** The learned way at which the computer answered last. A setup command takes the same one. */
  let usedWay: PlacedWay | undefined;
  const refused = new Set<string>();
  let waysTrust: Promise<Trust | undefined> | undefined;
  /** Only the host keys that this computer accepts already at the address of the connection. */
  const trustWays = async (): Promise<Trust | undefined> => {
    const entry = deps.entry();
    const { id, ownKey } = entry;
    const hostKeys = entry.hostKeys ?? (await deps.knownKeys?.(entry)) ?? [];
    return hostKeys.length ? deps.trustWays?.({ id, hostKeys, ownKey }) : undefined;
  };
  const mayHurry = (serverId: string | undefined) => {
    if (hasHub()) return !isHubInDoubt;
    if (hasHurried || !serverId || !deps.hubWays?.ledTo.includes(serverId)) return false;
    return (hasHurried = true);
  };
  return {
    label: "SSH",
    controlId: (id) => slotId(id, usedWay),
    ways() {
      const { serverId, ways = [], lastWay } = deps.entry();
      if (!serverId || !deps.trustWays) return undefined;
      const usable = ways.flatMap((way, slot): PlacedWay[] =>
        deps.acceptsWay?.(way) && !refused.has(wayKey(way)) ? [{ ...way, slot }] : [],
      );
      if (!usable.length) return undefined;
      waysTrust = trustWays().catch(() => undefined);
      const last = usable.find((way) => sameWay(way, lastWay));
      const rest = usable.filter((way) => way !== last);
      return { order: last ? [last, undefined, ...rest] : [undefined, ...rest], server: serverId };
    },
    refuse: (way) => void refused.add(wayKey(way)),
    async open(purpose, { person: isAskable, shared, throughHub = false, way: given }) {
      if (purpose === "attach" && !given) {
        isThroughHub = throughHub;
        usedWay = undefined;
      }
      const way = given ?? usedWay;
      const person = isAskable && !way;
      const check = await deps.openssh();
      if (!check.ok) return refuse("openssh", check.message);
      if (windows && !check.program) return refuse("openssh", windowsMissingMessage);
      const entry = deps.entry();
      const control = controlFor(deps, slotId(entry.id, way));
      if (!control.ok) return refuse("control-path", control.message);
      const client = shared && !windows;
      let trust: Trust | undefined;
      try {
        if (way && !client) trust = await waysTrust;
        else if (entry.hostKeys) trust = deps.trust?.(entry);
      } catch {
        trust = undefined;
      }
      if (way && !client && !trust)
        return refuse("no-host-key", "No host key of this computer is known.");
      if (entry.hostKeys && !trust)
        return refuse("host-keys", "Whaleshark could not write its files for this connection.");
      const { expected } = entry;
      if (expected) {
        const known = (await deps.knownKeys?.(entry)) ?? [];
        if (
          known.length &&
          !known.some((key) => expected.hostKeys.some((one) => sameHostKey(one, key)))
        )
          return {
            ok: false,
            classification: "not-listed",
            outcome: notTheListedOne(expected.name),
          };
      }
      let lead: Lead | undefined;
      if (!client && isThroughHub && hasHub()) lead = deps.hubWays?.open(entry.serverId!);
      if (throughHub) {
        isHubInDoubt = true;
        if (!lead) return refuse("no-hub-way", "The hub does not lead there now.");
      }
      const command = sshArguments(entry, control.path, {
        lead: lead?.askpass,
        way: client ? undefined : way,
        ...(purpose === "attach" &&
          !throughHub &&
          !client &&
          (way
            ? { connectSeconds: hasHub() ? directSeconds : learnedSeconds }
            : mayHurry(entry.serverId) && { connectSeconds: directSeconds })),
        trust,
        platform: deps.platform,
        person,
        shared: client,
        ...(purpose === "setup" && { setup: client ? "client" : "direct" }),
        home: deps.home,
        extraArgs: deps.extraArgs,
      });
      if (!command.ok) return refuse("invalid-entry", command.message);
      const [program = "ssh", ...args] = [
        ...(await launcherFor(deps)),
        check.program ?? "ssh",
        ...command.args,
      ];
      return {
        ok: true,
        ...(!client && { socket: control.path }),
        start: (askpass) => {
          // With `ControlMaster=yes`, `ssh` connects beside a socket that exists, and is then no master.
          if (!client) removeSocket(control.path);
          const child = deps.spawn(
            program,
            args,
            sshSpawnOptions(deps.env, askpass, deps.platform, lead?.askpass),
          );
          child.once("close", () => lead?.end());
          return child;
        },
      };
    },
    signIn: (paused, failed) => prompts?.begin(deps.entry(), paused, failed),
    startProblem: (code) =>
      code === "ENOENT"
        ? windows
          ? windowsMissingMessage
          : opensshMissingMessage
        : `The ssh program could not be started (${code ?? "unknown"})`,
    hasHubWay: (printed, code) => classify(printed, code).unreachable && hasHub(),
    explainThroughHub(printed, code) {
      const { classification, outcome } = classify(printed, code);
      const hasAnswered =
        outcome.state === "needs-person" || (code !== null && code !== sshFailedExit);
      return hasAnswered ? { classification, outcome } : undefined;
    },
    answered: (way) => {
      usedWay = way;
      if (way) return;
      refused.clear();
      hasHurried = false;
      if (isThroughHub) isHubInDoubt = false;
    },
    async explain(printed, code) {
      const { classification, outcome, unreachable, isSilent } = classify(printed, code);
      if (unreachable && outcome.state === "unavailable") {
        const hint = await deps.hint(deps.entry()).catch(() => undefined);
        if (hint)
          return {
            classification,
            outcome: { ...outcome, message: `${outcome.message}\n${hint}` },
            isSilent: isSilent && hint !== tailscaleOffMessage,
          };
      }
      return { classification, outcome, isSilent };
    },
    explainSetup(printed, code, started) {
      if (code !== sshFailedExit) return;
      if (started) return "";
      const { classification, outcome } = classify(printed, code);
      if (classification === "other") return "The connection closed.";
      if (outcome.state === "needs-person" && outcome.reason !== "host-key-changed")
        return "SSH needs you to sign in or check the host key.";
      return "message" in outcome ? outcome.message : "";
    },
  };
}

/** Each running `ssh` with its control socket, which an `ssh` that is killed leaves behind. */
const running = new Map<ChildProcess, string | undefined>();

export function removeSocket(path: string | undefined): void {
  if (!path) return;
  try {
    rmSync(path, { force: true });
  } catch {
    return;
  }
}

export function trackSetup(child: ChildProcess, socket?: string) {
  running.set(child, socket);
  child.once("error", () => running.delete(child));
  child.once("close", () => {
    running.delete(child);
    if (socket) removeSocket(socket);
  });
}

const stopped = new WeakSet<ChildProcess>();
export function stopChild(child: ChildProcess) {
  if (stopped.has(child)) return;
  stopped.add(child);
  child.stdin?.destroy();
  child.stdout?.destroy();
  child.stderr?.destroy();
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

export function killRunningSsh(): void {
  for (const [child, socket] of running) {
    stopChild(child);
    if (socket) removeSocket(socket);
  }
}

export const noAnswerMessage = (name: string) => `${name} did not answer within 30 seconds`;

type Phase = "waiting" | "status" | "ending" | "pipe" | "done";

class Run implements AttemptRun {
  #deps: CarrierDeps;
  #events: CarrierEvents;
  #phase: Phase = "waiting";
  #closed = false;
  #draining = false;
  readonly #kind: AttemptKind;
  readonly #way: PlacedWay | undefined;
  readonly #others: RunOptions["others"];
  hasAnswered = false;
  #child: ChildProcess | undefined;
  #entry: ReturnType<CarrierDeps["entry"]> | undefined;
  #reader = new StatusReader();
  #banner = new BannerReader();
  #signIn?: SignIn;
  #remaining = statusDeadlineMs;
  #startedAt = 0;
  #browser?: string;
  #stdout: Buffer = Buffer.alloc(0);
  #stderr: Buffer = Buffer.alloc(0);
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #killTimer: ReturnType<typeof setTimeout> | undefined;
  #ready!: () => void;
  readonly ready = new Promise<void>((resolve) => (this.#ready = resolve));

  get live() {
    return (
      this.#phase === "pipe" &&
      !this.#closed &&
      this.#child?.exitCode === null &&
      this.#child.signalCode === null
    );
  }
  #resolveExited!: () => void;
  /** What `ssh` printed when nothing answered at the address, once the hub leads there instead. */
  #direct?: { printed: Printed; code: number | null };
  readonly exited: Promise<void>;
  readonly #kept: KeptSignIn;
  #isShared = false;
  #hasConnected = false;

  constructor(
    kept: KeptSignIn,
    deps: CarrierDeps,
    events: CarrierEvents,
    { previous, kind, way, others }: RunOptions,
  ) {
    this.#kept = kept;
    this.#deps = deps;
    this.#events = events;
    this.exited = new Promise((resolve) => (this.#resolveExited = resolve));
    this.#kind = kind;
    this.#way = way;
    this.#others = others;
    this.#beginSignIn();
    void this.#start(previous);
  }

  #beginSignIn(): void {
    if (this.#kind !== "person") return;
    this.#signIn = this.#deps.transport.signIn?.(
      (paused) => this.#pause(paused),
      (message, outcome) =>
        outcome ? this.#fail("not-listed", outcome) : this.#needsPerson(message),
    );
  }

  get isThroughHub(): boolean {
    return this.#direct !== undefined;
  }

  async #start(previous?: Promise<void>): Promise<void> {
    const { transport } = this.#deps;
    const kind = this.#kind;
    const shared = !this.#direct && !this.#way && this.#kept.live;
    const person = !shared && kind === "person" && !!transport.signIn;
    const opened = await transport.open("attach", {
      kind,
      person,
      shared,
      ...(this.#direct && { throughHub: true }),
      ...(this.#way && { way: this.#way }),
    });
    if (this.#closed) return this.#resolveExited();
    this.#entry = this.#deps.entry();
    if (!opened.ok) {
      const { classification, outcome } = opened;
      if (this.#direct) return this.#failDirect(classification);
      return this.#fail(classification, outcome);
    }
    if (person && !this.#signIn)
      return this.#needsPerson("Whaleshark could not prepare the SSH prompts.");
    await previous;
    if (this.#closed) return this.#resolveExited();
    if (shared && !this.#kept.live) return this.#start();
    this.#isShared = shared;
    let child: ChildProcess;
    try {
      child = opened.start(shared ? undefined : this.#signIn?.askpass);
    } catch (error) {
      return this.#fail("spawn", {
        state: "unavailable",
        message: transport.startProblem((error as NodeJS.ErrnoException).code ?? "unknown"),
      });
    }
    this.#child = child;
    running.set(child, opened.socket);
    this.#phase = "status";
    this.#deadline = undefined;
    this.#remaining = transport.answerMs ?? statusDeadlineMs;
    this.#resume();
    child.stdin?.on("drain", () => this.#events.drained?.());
    child.stdin?.on("error", () => {});
    child.stdout?.on("data", (chunk: Buffer) => this.#onOutput(chunk));
    child.stderr?.on("data", (chunk: Buffer) => {
      if (this.#phase !== "status" || this.#closed) return;
      for (const address of this.#banner.push(chunk)) {
        if (address === this.#browser) continue;
        if (!this.#signIn) return this.#needsPerson("Tailscale asks you to sign in.");
        if (!this.#browser) {
          clearTimeout(this.#deadline);
          this.#deadline = setTimeout(() => this.#needsPerson("Sign-in timed out"), 300_000);
        }
        this.#browser = address;
        this.#signIn.banner(address);
      }
      this.#stderr = Buffer.concat([this.#stderr, chunk]);
      if (this.#stderr.length > maxStderrBytes) {
        this.#stderr = this.#stderr.subarray(this.#stderr.length - maxStderrBytes);
      }
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      running.delete(child);
      this.#resolveExited();
      this.#fail("spawn", {
        state: "unavailable",
        message: transport.startProblem(error.code),
      });
    });
    child.once("exit", () => {
      this.#events.exited?.();
      this.#revokeSignIn();
      if (!this.#closed && this.#deps.platform?.sshMultiplexing === false) {
        this.#draining = true;
        clearTimeout(this.#deadline);
        this.#deadline = setTimeout(() => {
          stopChild(child);
          void this.#onClose(child.exitCode, child.signalCode);
        }, drainAfterExitMs);
      }
      running.delete(child);
      removeSocket(opened.socket);
      clearTimeout(this.#killTimer);
      if (this.#phase !== "status" || this.#closed) this.#resolveExited();
    });
    child.once("close", (code, signal) => void this.#onClose(code, signal));
  }

  #needsPerson(message: string): void {
    this.#fail("auth", { state: "needs-person", reason: "auth", message });
  }

  #resume(): void {
    this.#startedAt = performance.now();
    this.#deadline = setTimeout(() => {
      this.#fail("no-answer", {
        state: "unavailable",
        message: noAnswerMessage(this.#entry!.name),
      });
    }, this.#remaining);
  }

  #pause(paused: boolean): void {
    if (this.#browser || this.#phase !== "status" || this.#closed) return;
    if (paused && this.#deadline !== undefined) {
      clearTimeout(this.#deadline);
      this.#deadline = undefined;
      this.#remaining -= performance.now() - this.#startedAt;
    } else if (!paused && this.#deadline === undefined) this.#resume();
  }

  #revokeSignIn(): void {
    this.#signIn?.end();
    this.#signIn = undefined;
  }

  #endSignIn(): void {
    this.#revokeSignIn();
    clearTimeout(this.#deadline);
  }

  #onOutput(chunk: Buffer): void {
    if (this.#closed) return;
    if (this.#phase === "pipe") {
      this.#events.data(chunk);
      return;
    }
    if (this.#phase !== "status") return;
    if (this.#stdout.length < maxStderrBytes)
      this.#stdout = Buffer.concat([this.#stdout, chunk]).subarray(0, maxStderrBytes);
    const scan = this.#reader.push(chunk);
    const entry = this.#entry!;
    switch (scan.kind) {
      case "more":
        return;
      case "too-much-output":
        return this.#fail("too-much-output", {
          state: "unavailable",
          message: `${entry.name} printed more than 64 KiB before the server answered. Check its login scripts.`,
        });
      case "line-too-long":
        return this.#fail("unknown-status", this.#unknownStatus(entry));
      case "line":
        break;
    }
    const status = parseStatus(scan.text);
    this.hasAnswered = true;
    if (!this.#draining) this.#deps.transport.answered?.(this.#way);
    switch (status.kind) {
      case "ok":
        if (this.#draining) return;
        this.#phase = "pipe";
        this.#hasConnected = true;
        this.#endSignIn();
        this.#ready();
        this.#events.connected();
        if (scan.rest.length > 0) this.#events.data(scan.rest);
        return;
      case "not-installed":
        return this.#fail("not-installed", { state: "not-installed", reason: "missing" });
      case "no-systemd":
        return this.#fail("no-systemd", { state: "not-installed", reason: "no-systemd" });
      case "not-running":
        return this.#fail("not-running", { state: "not-running" });
      case "unusable":
        return this.#fail("unusable", {
          state: "unavailable",
          message: `The server on ${entry.name} cannot open its socket${status.code ? ` (${status.code})` : ""}`,
        });
      case "unknown":
        return this.#fail("unknown-status", this.#unknownStatus(entry));
    }
  }

  #unknownStatus(entry: { name: string }): FailureOutcome {
    return {
      state: "unavailable",
      message: `${entry.name} answered with a status this app does not know. Update this app.`,
    };
  }

  async #onClose(code: number | null, signal: NodeJS.Signals | null): Promise<void> {
    if (this.#phase === "pipe") {
      clearTimeout(this.#deadline);
      this.#phase = "done";
      if (!this.#closed) this.#events.closed();
      return;
    }
    if (this.#phase !== "status" || this.#closed) return;
    const exit = code ?? signal ?? "none";
    const { transport } = this.#deps;
    const printed = { stdout: this.#stdout, stderr: this.#stderr };
    this.#phase = "ending";
    if (code === usageExit) {
      this.#endSignIn();
      this.hasAnswered = true;
      transport.answered?.(this.#way);
      return this.#fail("old-server", { state: "not-installed", reason: "old" }, exit);
    }
    if (this.#way) {
      const refusal = transport.explainThroughHub?.(printed, code);
      const outcome = refusal?.outcome ?? { state: "unavailable" as const, message: "" };
      return this.#fail(refusal?.classification ?? "unreachable", outcome, exit);
    }
    if (this.#others) {
      this.#endSignIn();
      await this.#others();
      if (this.#closed) return;
    }
    if (!this.#direct && transport.hasHubWay?.(printed, code)) {
      this.#endSignIn();
      this.#direct = { printed, code };
      return this.#startAgain();
    }
    this.#endSignIn();
    if (this.#direct) {
      const refusal = transport.explainThroughHub?.(printed, code);
      if (!refusal) return this.#failDirect("through-hub");
      return this.#fail(refusal.classification, refusal.outcome, exit);
    }
    const { classification, outcome, isSilent } = await transport.explain(printed, code);
    this.#fail(classification, outcome, exit, isSilent);
  }

  #startAgain(): void {
    this.#child = undefined;
    this.#draining = false;
    this.#reader = new StatusReader();
    this.#banner = new BannerReader();
    this.#browser = undefined;
    this.#stdout = Buffer.alloc(0);
    this.#stderr = Buffer.alloc(0);
    this.#deps.log(`${this.#deps.transport.label} ${this.#entry!.id}: goes through the hub`);
    this.#beginSignIn();
    void this.#start();
  }

  /** The hub could not help, so what counts is why the computer did not answer at its address. */
  async #failDirect(why: string): Promise<void> {
    const { printed, code } = this.#direct!;
    this.#endSignIn();
    this.#deps.log(`${this.#deps.transport.label} ${this.#entry!.id}: ${why}`);
    const { classification, outcome } = await this.#deps.transport.explain(printed, code);
    this.#fail(classification, outcome, code ?? "none");
  }

  #fail(
    classification: string,
    outcome: FailureOutcome,
    exit: number | string = this.#exitCode(),
    isSilent = false,
  ): void {
    if (this.#phase === "done" || this.#closed) return;
    const keeps = classification === "not-installed" && this.#keepsSignIn();
    this.#phase = "done";
    this.#closed = true;
    this.#endSignIn();
    if (keeps) this.#kept.keep(this.#child!);
    this.#deps.log(
      `${this.#deps.transport.label} ${this.#entry?.id ?? "unknown"}${this.#way ? ` by ${wayName(this.#way)}` : ""}: ${classification} (exit ${exit})`,
    );
    this.#events.failed({
      message: "message" in outcome ? outcome.message : "",
      outcome,
      ...(isSilent && { isSilent }),
    });
    if (keeps) return this.#resolveExited();
    this.#terminate();
    this.#resolveWithoutChild();
  }

  #keepsSignIn(): boolean {
    return (
      this.#kind === "person" &&
      !!this.#deps.transport.signIn &&
      (this.#deps.platform ?? linux).sshMultiplexing &&
      !this.#isShared &&
      !this.#direct &&
      this.#child?.exitCode === null &&
      this.#child.signalCode === null
    );
  }

  /** Whether the server answered over the sign-in that is kept. */
  get usedKept(): boolean {
    return this.#isShared && this.#hasConnected;
  }

  #exitCode(): number | string {
    const child = this.#child;
    return child?.exitCode ?? child?.signalCode ?? "none";
  }

  #terminate(): void {
    const child = this.#child;
    if (!child) return;
    if (!(this.#deps.platform ?? linux).sshMultiplexing) {
      stopChild(child);
      return;
    }
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    clearTimeout(this.#killTimer);
    this.#killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, killAfterMs);
  }

  unsentBytes(): number {
    return this.#child?.stdin?.writableLength ?? 0;
  }

  write(bytes: Uint8Array): void {
    if (this.#phase !== "pipe" || this.#closed || this.#draining) return;
    const stdin = this.#child?.stdin;
    if (stdin && !stdin.destroyed) {
      if (this.#deps.platform?.sshMultiplexing === false)
        stdin.write(bytes, () => this.#events.drained?.());
      else stdin.write(bytes);
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#endSignIn();
    this.#terminate();
    this.#resolveWithoutChild();
  }

  #resolveWithoutChild(): void {
    const child = this.#child;
    if (!child || child.exitCode !== null || child.signalCode !== null) this.#resolveExited();
  }
}

export function sshCarrier(deps: SshCarrierDeps) {
  const transport = sshTransport(deps);
  const control = (id: string) => deps.control(transport.controlId(id));
  return carrierFor({ ...deps, control, transport });
}

/** Runs a setup command after the ones before it, beside the link when that is up. */
export type CommandQueue<Deps extends CarrierDeps = CarrierDeps> = <T>(
  work: (deps: Deps, live: boolean) => Promise<T>,
) => Promise<T>;

/** Runs are serialised: a new program starts only after the one before it has exited. */
export function carrierFor<Deps extends CarrierDeps>(deps: Deps) {
  const kept = new KeptSignIn();
  let last: Promise<void> = Promise.resolve();
  let master: AttemptRun | undefined;
  let command: Promise<void> = Promise.resolve();
  const forwards = new Map<ChildProcess, Promise<void>>();
  function trackForward(child: ChildProcess) {
    trackSetup(child);
    const closed = new Promise<void>((resolve) => {
      child.once("close", () => {
        forwards.delete(child);
        resolve();
      });
    });
    forwards.set(child, closed);
    return closed;
  }
  const open: OpenCarrier = (events, kind = "background") => {
    const closing = [...forwards.values()];
    for (const child of forwards.keys()) stopChild(child);
    const previous = closing.length ? Promise.all([last, ...closing]).then(() => {}) : last;
    const { transport } = deps;
    const single = (to: CarrierEvents, options: RunOptions) => new Run(kept, deps, to, options);
    const ways = kept.live ? undefined : transport.ways?.();
    const run = ways
      ? new Race({
          ways,
          kind,
          previous,
          events,
          run: single,
          refuse: (way) => transport.refuse?.(way),
        })
      : single(events, { kind, previous });
    master = run;
    const exited = run.exited.then(() => (run.usedKept ? kept.end() : undefined));
    last = Promise.all([last, exited]).then(() => {});
    return run;
  };
  function setup<T>(work: (deps: Deps, live: boolean) => Promise<T>): Promise<T> {
    const link = master;
    const before = last;
    const result = command.then(async () => {
      if (link) await Promise.race([link.ready, link.exited]);
      if (link?.live)
        return work({ ...deps, trackForward, live: () => link.live && master === link }, true);
      await before;
      return kept.live ? work({ ...deps, live: () => kept.live }, true) : work(deps, false);
    });
    command = result.then(
      () => {},
      () => {},
    );
    last = Promise.all([before, command]).then(() => {});
    return result;
  }
  function forgetSignIn() {
    last = Promise.all([last, kept.end()]).then(() => {});
  }
  return Object.assign(open, { setup, forgetSignIn });
}
