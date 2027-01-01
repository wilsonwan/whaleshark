import { bestEffort } from "../best-effort.ts";
import { realpathSync } from "node:fs";
import { constants } from "node:os";
import { SerializeAddon } from "@xterm/addon-serialize";
import headless from "@xterm/headless";
import type { IPty } from "node-pty";
import {
  errorCode,
  type InstalledShell,
  maxTerminalFrameBytes,
  maxTerminalSnapshotBytes,
} from "@whaleshark/protocol";
import { killGraceMs, killProcessGroup } from "../agent-process.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import { foregroundProgram } from "./foreground.ts";
import { maxReadLines, type HostTerminal, type ReadResult } from "./host-protocol.ts";
import { programs } from "../program.ts";
import { startPty } from "./pty.ts";
import { PtyInput } from "./pty-input.ts";
import { terminalShell } from "./shell.ts";
import { terminalTitle } from "./title.ts";

export const scrollbackLines = maxReadLines;
/** While more output than this waits for the headless terminal or the server, the pty is not read. */
export const maxWaitingOutput = 1024 * 1024;
export const resumeOutputBelow = 256 * 1024;
export const maxWaitingInput = 1024 * 1024;
/** The scrollback lines a snapshot tries, in order, until one fits in 4 MiB. */
export const snapshotScrollback = [scrollbackLines, 250, 0] as const;

const signalNames = new Map<number, string>(
  Object.entries(constants.signals).map(([name, number]) => [number, name]),
);

const encoder = new TextEncoder();

export interface HostedTerminalOptions {
  record: HostTerminal;
  shell: string;
  windowsShell?: InstalledShell;
  warning?: string;
  env: Record<string, string>;
  clock: SessionClock;
  /** Output the headless terminal has read, in order. */
  onOutput: (terminal: HostedTerminal) => void;
  /** The title or foreground program changed, or the shell exited and its output is all read. */
  onChanged: (terminal: HostedTerminal) => void;
}

export class HostedTerminal {
  readonly record: HostTerminal;
  #options: HostedTerminalOptions;
  #pty: IPty | undefined;
  #screen: headless.Terminal;
  #serializer: SerializeAddon;
  #input?: PtyInput;
  #resizeMode: "unix" | "waiting" | "windows";
  #waiting = 0;
  #paused = false;
  #outbox: Uint8Array[] = [];
  #outboxBytes = 0;
  #unacked = 0;
  #killTimer: unknown;
  #foregroundTimer: unknown;
  #closed = false;

  constructor(options: HostedTerminalOptions, system = programs) {
    this.#options = options;
    this.record = options.record;
    const { cols, rows, command } = this.record;
    const { executable, args } = terminalShell(
      system,
      options.env,
      options.shell,
      command?.line,
      options.windowsShell,
    );
    this.#screen = new headless.Terminal({
      cols,
      rows,
      scrollback: scrollbackLines,
      allowProposedApi: true,
    });
    this.#serializer = new SerializeAddon();
    this.#screen.loadAddon(this.#serializer);
    this.#screen.onTitleChange((text) => {
      const title = terminalTitle(text);
      if (title === this.record.title) return;
      this.record.title = title;
      options.onChanged(this);
    });
    const settings = {
      name: "xterm-256color",
      cols,
      rows,
      cwd: this.record.folder,
      env: options.env,
      encoding: null,
    };
    const pty = startPty(executable, args, settings, system);
    this.#pty = pty;
    this.#resizeMode = system.windows ? "waiting" : "unix";
    // ConPTY has no writable file descriptor. On Unix we track queued bytes ourselves.
    if (!system.windows)
      this.#input = new PtyInput((pty as unknown as { _fd: number })._fd, options.clock);
    if (options.warning) this.record.shellWarning = options.warning;
    pty.onData((data) => this.#read(typeof data === "string" ? encoder.encode(data) : data));
    pty.onExit(({ exitCode, signal }) => this.#exited(exitCode, signal ?? 0));
    if (process.platform === "linux" && this.record.target.session && !this.record.command) {
      bestEffort(() => {
        this.record.shellExecutable = realpathSync(executable);
      });
      this.#followForeground(pty);
    }
  }

  #followForeground(pty: IPty) {
    this.#foregroundTimer = this.#options.clock.setTimeout(() => {
      void foregroundProgram(pty.pid, "/proc", this.record.shellExecutable).then((name) => {
        if (this.#pty !== pty || this.#foregroundTimer === undefined) return;
        if (this.record.foreground !== name) {
          if (name) this.record.foreground = name;
          else delete this.record.foreground;
          this.#options.onChanged(this);
        }
        this.#followForeground(pty);
      });
    }, 750);
  }

  get pid(): number | undefined {
    return this.#pty?.pid;
  }

  get waitingOutput(): number {
    return this.#waiting;
  }

  get waitingInput(): number {
    return this.#input?.waiting ?? 0;
  }

  get paused(): boolean {
    return this.#paused;
  }

  /** Takes the output read so far, joined into chunks of at most 64 KiB, and counts it as sent. */
  takeOutput(): Uint8Array[] {
    if (this.#outboxBytes === 0) return [];
    const chunks: Uint8Array[] = [];
    let chunk = new Uint8Array(Math.min(this.#outboxBytes, maxTerminalFrameBytes));
    let filled = 0;
    for (const piece of this.#outbox) {
      let offset = 0;
      while (offset < piece.length) {
        const take = Math.min(piece.length - offset, chunk.length - filled);
        chunk.set(piece.subarray(offset, offset + take), filled);
        offset += take;
        filled += take;
        this.#outboxBytes -= take;
        if (filled === chunk.length) {
          chunks.push(chunk);
          chunk = new Uint8Array(Math.min(this.#outboxBytes, maxTerminalFrameBytes));
          filled = 0;
        }
      }
    }
    this.#outbox = [];
    for (const each of chunks) this.record.offset += each.length;
    return chunks;
  }

  /** Output given to the server, which it acknowledges when it has handled it. */
  sent(bytes: number): void {
    this.#unacked += bytes;
  }

  acknowledged(bytes: number): void {
    const released = Math.min(bytes, this.#unacked);
    this.#unacked -= released;
    this.release(released);
  }

  /** The server went away: what it did not acknowledge is no longer waited for. */
  disconnected(): void {
    this.release(this.#unacked);
    this.#unacked = 0;
  }

  /** Output that no longer waits: acknowledged, or dropped with no server to take it. */
  release(bytes: number): void {
    this.#waiting -= bytes;
    if (this.#paused && this.#waiting < resumeOutputBelow && this.#pty) {
      this.#paused = false;
      this.#pty.resume();
    }
  }

  /** Runs `callback` once the headless terminal has read every byte read so far, and no more. */
  afterRead(callback: () => void): void {
    this.#screen.write("", callback);
  }

  /**
   * The terminal as it looks now, as bytes that draw it, with as much scrollback as fits in 4 MiB.
   * Call it from `afterRead`.
   */
  snapshot(): Uint8Array {
    for (const scrollback of snapshotScrollback) {
      const bytes = encoder.encode(this.#serializer.serialize({ scrollback }));
      if (bytes.length <= maxTerminalSnapshotBytes) return bytes;
    }
    return new Uint8Array();
  }

  /**
   * The last lines of the scrollback and screen, down to the cursor or the last line with text,
   * whichever is lower. With `joined`, and always for a job, the rows of a wrapped line are one
   * line. Call it from `afterRead`.
   */
  read(lines: number, joined = this.record.job !== undefined): ReadResult {
    const buffer = this.#screen.buffer.active;
    let end = buffer.baseY + buffer.cursorY + 1;
    for (let index = buffer.length - 1; index >= end; index--) {
      if (buffer.getLine(index)?.translateToString(true).trim()) {
        end = index + 1;
        break;
      }
    }
    const text: string[] = [];
    let start = end;
    for (let remaining = lines; start > 0 && remaining > 0;) {
      start--;
      if (!joined || !buffer.getLine(start)?.isWrapped) remaining--;
    }
    let line = "";
    for (let index = start; index < end; index++) {
      const continues = joined && index + 1 < end && buffer.getLine(index + 1)?.isWrapped;
      line += buffer.getLine(index)?.translateToString(!continues) ?? "";
      if (!continues) {
        text.push(line.replace(/ +$/, ""));
        line = "";
      }
    }
    return {
      lines: text,
      cursor: { row: buffer.cursorY, col: buffer.cursorX },
      alternate: buffer.type === "alternate",
      offset: this.record.offset,
    };
  }

  /** Refuses more than 1 MiB including any bytes queued by the host. */
  input(data: Uint8Array): boolean {
    if (this.waitingInput + data.length > maxWaitingInput) return false;
    if (this.#input) this.#input.push(data);
    else {
      try {
        this.#pty?.write(Buffer.from(data));
      } catch {
        throw new MethodError(errorCode.internal, "Could not write to the terminal.");
      }
    }
    return true;
  }

  resize(cols: number, rows: number): void {
    if (this.#resizeMode === "unix") this.#pty?.resize(cols, rows);
    if (this.#resizeMode === "windows") {
      try {
        this.#pty?.resize(cols, rows);
      } catch (error) {
        // ConPTY can finish before node-pty delivers the last output and emits exit.
        if (
          !(error instanceof Error) ||
          error.message !== "Cannot resize a pty that has already exited"
        )
          throw new MethodError(errorCode.internal, "Could not resize the terminal.");
      }
    }
    this.#screen.resize(cols, rows);
    this.record.cols = cols;
    this.record.rows = rows;
  }

  /**
   * Hangs up the shell's process group and closes the pseudo-terminal, then gives the group
   * `SIGKILL` after `killGraceMs`.
   */
  close(): void {
    this.#options.clock.clearTimeout(this.#foregroundTimer);
    const pty = this.#pty;
    this.#pty = undefined;
    this.#closed = true;
    this.#input?.close();
    this.#screen.dispose();
    this.#outbox = [];
    this.#outboxBytes = 0;
    if (pty === undefined) return;
    const group = pty.pid;
    bestEffort(() => {
      process.kill(-group, "SIGHUP");
    });
    // node-pty closes the pseudo-terminal only in `destroy`, which its types leave out.
    (pty as unknown as { destroy(): void }).destroy();
    this.#killTimer = this.#options.clock.setTimeout(() => killProcessGroup(group), killGraceMs);
  }

  stopTimers(): void {
    this.#options.clock.clearTimeout(this.#killTimer);
    this.#options.clock.clearTimeout(this.#foregroundTimer);
    this.#foregroundTimer = undefined;
  }

  #read(data: Uint8Array): void {
    if (this.#closed || this.#pty === undefined) return;
    // node-pty runs early Windows resizes outside the caller's try block during the first data event.
    if (this.#resizeMode === "waiting") {
      this.#resizeMode = "windows";
      queueMicrotask(() => {
        const { cols, rows } = this.record;
        const pty = this.#pty;
        if (pty && (pty.cols !== cols || pty.rows !== rows))
          bestEffort(() => pty.resize(cols, rows));
      });
    }
    this.#waiting += data.length;
    if (!this.#paused && this.#waiting > maxWaitingOutput) {
      this.#paused = true;
      this.#pty.pause();
    }
    this.#screen.write(data, () => {
      if (this.#closed) return;
      this.#outbox.push(data);
      this.#outboxBytes += data.length;
      this.#options.onOutput(this);
    });
  }

  #exited(code: number, signal: number): void {
    const pty = this.#pty;
    if (pty === undefined) return;
    this.#input?.close();
    this.#screen.write("", () => {
      if (this.#closed) return;
      this.#pty = undefined;
      this.#options.clock.clearTimeout(this.#foregroundTimer);
      delete this.record.foreground;
      this.record.state = "exited";
      this.record.exit =
        signal === 0
          ? { code, signal: null }
          : { code: null, signal: signalNames.get(signal) ?? `SIG${signal}` };
      this.#options.onChanged(this);
    });
  }
}
