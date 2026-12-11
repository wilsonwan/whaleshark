import type { ChildProcess } from "node:child_process";
import type { Carrier, CarrierEvents, OpenCarrier } from "../server-connection";
import type { FailureOutcome } from "../server-state";
import { sshArguments, sshSpawnOptions } from "./command";
import type { ControlPathResult } from "./private-folder";
import type { MachineEntry } from "./entry";
import { classifyFailure, usageExit } from "./failure";
import type { OpenSshCheck } from "./openssh";
import type { Spawn } from "./run-limited";

/** The status line starts with this, then the version `1`, then the reason. */
export const statusPrefix = "WHALESHARK-ATTACH ";
/** What may arrive before the status line: a login script can print there. */
export const maxBytesBeforeStatus = 64 * 1024;
/** The status line, without its line break. */
export const maxStatusLineBytes = 128;
/** The status line must arrive this long after `ssh` is started. */
export const statusDeadlineMs = 30_000;
/** Only the end of what `ssh` prints on standard error is kept. */
export const maxStderrBytes = 16 * 1024;
/** After SIGTERM, an `ssh` that is still running is killed this much later. */
export const killAfterMs = 2_000;

const marker = Buffer.from(statusPrefix);
const errorCode = /^[A-Z0-9_]{1,32}$/;

export type StatusScan =
  | { kind: "more" }
  | { kind: "line"; text: string; rest: Buffer }
  | { kind: "too-much-output" }
  | { kind: "line-too-long" };

/** Finds the status line in the bytes a machine prints, and discards what comes before it. */
export class StatusReader {
  #buffer: Buffer = Buffer.alloc(0);
  #discarded = 0;

  push(chunk: Uint8Array): StatusScan {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const at = this.#buffer.indexOf(marker);
    if (at < 0) {
      // A partial marker can be at the end; everything before it is gone for good.
      const keep = Math.min(this.#buffer.length, marker.length - 1);
      this.#discarded += this.#buffer.length - keep;
      this.#buffer = this.#buffer.subarray(this.#buffer.length - keep);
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

/** Reads `WHALESHARK-ATTACH 1 <reason>`. A code is kept only when it is 1 to 32 of `[A-Z0-9_]`. */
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

export interface SshCarrierDeps {
  /** The entry as it is now: an edit reaches the next attempt. */
  entry: () => MachineEntry;
  openssh: () => Promise<OpenSshCheck>;
  /** The private folder and the machine's control socket, or why they cannot be used. */
  control: (id: string) => ControlPathResult;
  /** The second line of an `unavailable` message, for a tailnet host. */
  hint: (entry: MachineEntry) => Promise<string | undefined>;
  spawn: Spawn;
  /** A program and its arguments that replace themselves with `ssh`. None when empty. */
  launcher?: () => Promise<readonly string[]>;
  env: NodeJS.ProcessEnv;
  /** Arguments before the forced options, for tests only. */
  extraArgs?: readonly string[];
  home?: string;
  log: (line: string) => void;
}

/** Every `ssh` this app started and that has not ended. */
const running = new Set<ChildProcess>();

/**
  Kills every `ssh` still running, at once. The app calls it as it exits, when the wait for a
  stubborn one's SIGKILL is not possible.
*/
export function killRunningSsh(): void {
  for (const child of running) child.kill("SIGKILL");
}

type Phase = "waiting" | "status" | "ending" | "pipe" | "done";

class SshRun implements Carrier {
  #deps: SshCarrierDeps;
  #events: CarrierEvents;
  #phase: Phase = "waiting";
  #closed = false;
  #child: ChildProcess | undefined;
  #entry: MachineEntry | undefined;
  #reader = new StatusReader();
  #stderr: Buffer = Buffer.alloc(0);
  #deadline: ReturnType<typeof setTimeout> | undefined;
  #killTimer: ReturnType<typeof setTimeout> | undefined;
  #resolveExited!: () => void;
  /** Resolves when the `ssh` of this run has ended, or when none was started. */
  readonly exited: Promise<void>;

  constructor(deps: SshCarrierDeps, events: CarrierEvents, previous: Promise<void>) {
    this.#deps = deps;
    this.#events = events;
    this.exited = new Promise((resolve) => (this.#resolveExited = resolve));
    void this.#start(previous);
  }

  async #start(previous: Promise<void>): Promise<void> {
    const check = await this.#deps.openssh();
    if (this.#closed) return this.#resolveExited();
    const entry = this.#deps.entry();
    this.#entry = entry;
    if (!check.ok) return this.#fail("openssh", { state: "unavailable", message: check.message });
    const control = this.#deps.control(entry.id);
    if (!control.ok)
      return this.#fail("control-path", { state: "unavailable", message: control.message });
    const command = sshArguments(entry, control.path, {
      home: this.#deps.home,
      extraArgs: this.#deps.extraArgs,
    });
    if (!command.ok)
      return this.#fail("invalid-entry", { state: "unavailable", message: command.message });
    const [program = "ssh", ...args] = [
      ...((await this.#deps.launcher?.()) ?? []),
      "ssh",
      ...command.args,
    ];
    await previous;
    if (this.#closed) return this.#resolveExited();
    let child: ChildProcess;
    try {
      child = this.#deps.spawn(program, args, sshSpawnOptions(this.#deps.env));
    } catch (error) {
      return this.#fail("spawn", {
        state: "unavailable",
        message: `The ssh program could not be started (${(error as NodeJS.ErrnoException).code ?? "unknown"})`,
      });
    }
    this.#child = child;
    running.add(child);
    this.#phase = "status";
    this.#deadline = setTimeout(() => {
      if (this.#phase !== "status") return;
      this.#fail("no-answer", {
        state: "unavailable",
        message: `${entry.name} did not answer within 30 seconds`,
      });
    }, statusDeadlineMs);
    child.stdin?.on("error", () => {});
    child.stdout?.on("data", (chunk: Buffer) => this.#onOutput(chunk));
    child.stderr?.on("data", (chunk: Buffer) => {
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
            ? "The ssh program was not found. Install OpenSSH 8.4 or newer."
            : `The ssh program could not be started (${error.code ?? "unknown"})`,
      });
    });
    child.once("exit", () => {
      running.delete(child);
      clearTimeout(this.#killTimer);
      this.#resolveExited();
    });
    child.once("close", (code, signal) => void this.#onClose(code, signal));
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
        clearTimeout(this.#deadline);
        this.#phase = "pipe";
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
      this.#phase = "done";
      if (!this.#closed) this.#events.closed();
      return;
    }
    if (this.#phase !== "status" || this.#closed) return;
    const entry = this.#entry!;
    const exit = code ?? signal ?? "none";
    this.#phase = "ending";
    clearTimeout(this.#deadline);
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
    clearTimeout(this.#deadline);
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
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    clearTimeout(this.#killTimer);
    this.#killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, killAfterMs);
  }

  write(bytes: Uint8Array): void {
    if (this.#phase !== "pipe" || this.#closed) return;
    const stdin = this.#child?.stdin;
    if (stdin && !stdin.destroyed) stdin.write(bytes);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#deadline);
    this.#terminate();
    if (!this.#child) this.#resolveExited();
  }
}

/**
  An `OpenCarrier` that runs the system `ssh` to a machine and joins to the server's socket there
  with the server's `attach`. The carrier never reads what follows the status line: the
  protocol's bytes pass through unchanged. One machine's runs are serialised: a new `ssh` starts
  only after the one before it has exited.
*/
export function sshCarrier(deps: SshCarrierDeps): OpenCarrier {
  let last: Promise<void> = Promise.resolve();
  return (events) => {
    const run = new SshRun(deps, events, last);
    last = Promise.all([last, run.exited]).then(() => {});
    return run;
  };
}
