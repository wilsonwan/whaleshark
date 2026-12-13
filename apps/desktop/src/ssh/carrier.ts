import { linux, type Platform } from "../platform";
import type { ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import type { AttemptKind, Carrier, CarrierEvents, OpenCarrier } from "../server-connection";
import type { FailureOutcome } from "../server-state";
import type { AskpassServer, SignIn } from "./askpass-server";
import { sshArguments, sshSpawnOptions } from "./command";
import type { ControlPathResult } from "./private-folder";
import type { MachineEntry } from "./entry";
import { classifyFailure, usageExit } from "./failure";
import { windowsMissingMessage, type OpenSshCheck } from "./openssh";
import type { Spawn } from "./run-limited";

export const statusPrefix = "WHALESHARK-ATTACH ";
/** A machine's login script can print before the status line. */
export const maxBytesBeforeStatus = 64 * 1024;
export const maxStatusLineBytes = 128;
export const statusDeadlineMs = 30_000;
export const maxStderrBytes = 16 * 1024;
export const killAfterMs = 2_000;
const drainAfterExitMs = 2_000;

const marker = Buffer.from(statusPrefix);
const errorCode = /^[A-Z0-9_]{1,32}$/;

export type StatusScan =
  | { kind: "more" }
  | { kind: "line"; text: string; rest: Buffer }
  | { kind: "too-much-output" }
  | { kind: "line-too-long" };

export class StatusReader {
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
  | { kind: "unusable"; code?: string }
  | { kind: "unknown" };

export function parseStatus(line: string): Status {
  const reason = line.startsWith(`${statusPrefix}1 `) ? line.slice(statusPrefix.length + 2) : "";
  if (reason === "ok" || reason === "not-running" || reason === "not-installed") {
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

export interface SshCarrierDeps {
  platform?: Platform;
  live?: () => boolean;
  trackForward?: (child: ChildProcess) => Promise<void>;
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
  log: (line: string) => void;
}

export function controlFor(deps: SshCarrierDeps, id: string) {
  return deps.platform?.sshMultiplexing === false
    ? { ok: true as const, path: undefined }
    : deps.control(id);
}
export async function launcherFor(deps: SshCarrierDeps) {
  return deps.platform?.sshMultiplexing === false ? [] : (deps.launcher?.() ?? []);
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

class SshRun implements Carrier {
  #deps: SshCarrierDeps;
  #events: CarrierEvents;
  #phase: Phase = "waiting";
  #closed = false;
  #draining = false;
  #child: ChildProcess | undefined;
  #entry: MachineEntry | undefined;
  #reader = new StatusReader();
  #banner = new BannerReader();
  #signIn?: SignIn;
  #remaining = statusDeadlineMs;
  #startedAt = 0;
  #browser?: string;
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
  readonly exited: Promise<void>;

  constructor(
    deps: SshCarrierDeps,
    events: CarrierEvents,
    previous: Promise<void>,
    kind: AttemptKind,
  ) {
    this.#deps = deps;
    this.#events = events;
    this.exited = new Promise((resolve) => (this.#resolveExited = resolve));
    if (kind === "person") {
      this.#signIn = deps.prompts?.begin(
        deps.entry(),
        (paused) => this.#pause(paused),
        (message) => this.#needsPerson(message),
      );
    }
    void this.#start(previous, kind);
  }

  async #start(previous: Promise<void>, kind: AttemptKind): Promise<void> {
    const check = await this.#deps.openssh();
    if (this.#closed) return this.#resolveExited();
    const entry = this.#deps.entry();
    this.#entry = entry;
    if (!check.ok) return this.#fail("openssh", { state: "unavailable", message: check.message });
    if (this.#deps.platform?.sshMultiplexing === false && !check.program)
      return this.#fail("openssh", { state: "unavailable", message: windowsMissingMessage });
    if (kind === "person" && !this.#signIn)
      return this.#needsPerson("Whaleshark could not prepare the SSH prompts.");
    const control = controlFor(this.#deps, entry.id);
    if (!control.ok)
      return this.#fail("control-path", { state: "unavailable", message: control.message });
    const command = sshArguments(entry, control.path, {
      platform: this.#deps.platform,
      person: kind === "person",
      home: this.#deps.home,
      extraArgs: this.#deps.extraArgs,
    });
    if (!command.ok)
      return this.#fail("invalid-entry", { state: "unavailable", message: command.message });
    const [program = "ssh", ...args] = [
      ...(await launcherFor(this.#deps)),
      check.program ?? "ssh",
      ...command.args,
    ];
    await previous;
    if (this.#closed) return this.#resolveExited();
    // With `ControlMaster=yes`, `ssh` connects beside a socket that exists, and is then no master.
    removeSocket(control.path);
    let child: ChildProcess;
    try {
      child = this.#deps.spawn(
        program,
        args,
        sshSpawnOptions(this.#deps.env, this.#signIn?.askpass, this.#deps.platform),
      );
    } catch (error) {
      return this.#fail("spawn", {
        state: "unavailable",
        message: `The ssh program could not be started (${(error as NodeJS.ErrnoException).code ?? "unknown"})`,
      });
    }
    this.#child = child;
    running.set(child, control.path);
    this.#phase = "status";
    this.#resume();
    child.stdin?.on("drain", () => this.#events.drained?.());
    child.stdin?.on("error", () => {});
    child.stdout?.on("data", (chunk: Buffer) => this.#onOutput(chunk));
    child.stderr?.on("data", (chunk: Buffer) => {
      if (this.#phase !== "status" || this.#closed) return;
      for (const address of this.#banner.push(chunk)) {
        if (address === this.#browser) continue;
        if (!this.#signIn)
          return this.#needsPerson("Tailscale asks you to sign in. Press Connect.");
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
        message:
          error.code === "ENOENT"
            ? this.#deps.platform?.sshMultiplexing === false
              ? windowsMissingMessage
              : "The ssh program was not found. Install OpenSSH 8.4 or newer."
            : `The ssh program could not be started (${error.code ?? "unknown"})`,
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
      removeSocket(control.path);
      clearTimeout(this.#killTimer);
      this.#resolveExited();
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
    const scan = this.#reader.push(chunk);
    const entry = this.#entry!;
    switch (scan.kind) {
      case "more":
        return;
      case "too-much-output":
        return this.#fail("too-much-output", {
          state: "unavailable",
          message: `The machine printed more than 64 KiB before the server answered. Check the login scripts on ${entry.name}.`,
        });
      case "line-too-long":
        return this.#fail("unknown-status", this.#unknownStatus(entry));
      case "line":
        break;
    }
    const status = parseStatus(scan.text);
    switch (status.kind) {
      case "ok":
        if (this.#draining) return;
        this.#phase = "pipe";
        this.#endSignIn();
        this.#ready();
        this.#events.connected();
        if (scan.rest.length > 0) this.#events.data(scan.rest);
        return;
      case "not-installed":
        return this.#fail("not-installed", { state: "not-installed", reason: "missing" });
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

  #unknownStatus(entry: MachineEntry): FailureOutcome {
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
    const entry = this.#entry!;
    const exit = code ?? signal ?? "none";
    this.#phase = "ending";
    this.#endSignIn();
    if (code === usageExit) {
      return this.#fail("old-server", { state: "not-installed", reason: "old" }, exit);
    }
    const classified = classifyFailure(this.#stderr.toString("utf8"), code, entry.host);
    let { outcome } = classified;
    if (classified.unreachable && outcome.state === "unavailable") {
      const hint = await this.#deps.hint(entry).catch(() => undefined);
      if (hint) outcome = { ...outcome, message: `${outcome.message}\n${hint}` };
    }
    this.#fail(classified.classification, outcome, exit);
  }

  #fail(
    classification: string,
    outcome: FailureOutcome,
    exit: number | string = this.#exitCode(),
  ): void {
    if (this.#phase === "done" || this.#closed) return;
    this.#phase = "done";
    this.#closed = true;
    this.#endSignIn();
    this.#deps.log(`SSH ${this.#entry?.id ?? "unknown"}: ${classification} (exit ${exit})`);
    this.#events.failed({ message: "message" in outcome ? outcome.message : "", outcome });
    this.#terminate();
    if (!this.#child) this.#resolveExited();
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
    if (!this.#child) this.#resolveExited();
  }
}

/** Runs are serialised: a new `ssh` starts only after the one before it has exited. */
export function sshCarrier(deps: SshCarrierDeps) {
  let last: Promise<void> = Promise.resolve();
  let master: SshRun | undefined;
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
    const run = new SshRun(deps, events, previous, kind);
    master = run;
    last = Promise.all([last, run.exited]).then(() => {});
    return run;
  };
  function setup<T>(work: (deps: SshCarrierDeps, live: boolean) => Promise<T>): Promise<T> {
    const link = master;
    const before = last;
    const result = command.then(async () => {
      if (link) await Promise.race([link.ready, link.exited]);
      if (link?.live)
        return work({ ...deps, trackForward, live: () => link.live && master === link }, true);
      await before;
      return work(deps, false);
    });
    command = result.then(
      () => {},
      () => {},
    );
    last = Promise.all([before, command]).then(() => {});
    return result;
  }
  return Object.assign(open, { setup });
}
