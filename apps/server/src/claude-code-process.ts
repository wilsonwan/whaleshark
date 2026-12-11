import { EventEmitter } from "node:events";
import { PassThrough, type Writable } from "node:stream";
import type { SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import type { ProcessExit } from "./agent-process.ts";

/** The longest line of its output that is read. */
export const maxLine = 8 * 1024 * 1024;

const outputBufferBytes = 1024 * 1024;

/** An agent process as the Agent SDK drives it: it writes what it is given to `stdout`. */
export class SdkProcess implements SpawnedProcess {
  readonly stdin: Writable;
  readonly stdout = new PassThrough({ highWaterMark: outputBufferBytes });
  #events = new EventEmitter();
  #close: () => Promise<void>;
  #killed = false;
  #exitCode: number | null = null;
  #signalCode: NodeJS.Signals | null = null;

  constructor(stdin: Writable, close: () => Promise<void>) {
    this.stdin = stdin;
    this.#close = close;
  }

  get killed(): boolean {
    return this.#killed;
  }

  get exitCode(): number | null {
    return this.#exitCode;
  }

  get signalCode(): NodeJS.Signals | null {
    return this.#signalCode;
  }

  kill(): boolean {
    this.#killed = true;
    void this.#close();
    return true;
  }

  on(event: "exit" | "error", listener: (...args: never[]) => void): void {
    this.#events.on(event, listener as (...args: unknown[]) => void);
  }

  once(event: "exit" | "error", listener: (...args: never[]) => void): void {
    this.#events.once(event, listener as (...args: unknown[]) => void);
  }

  off(event: "exit" | "error", listener: (...args: never[]) => void): void {
    this.#events.off(event, listener as (...args: unknown[]) => void);
  }

  failToStart(error: Error): void {
    if (this.#events.listenerCount("error") > 0) this.#events.emit("error", error);
  }

  end(exit: ProcessExit): void {
    this.stdout.end();
    this.#exitCode = exit.code;
    this.#signalCode = exit.signal as NodeJS.Signals | null;
    this.#events.emit("exit", exit.code, exit.signal);
  }
}
