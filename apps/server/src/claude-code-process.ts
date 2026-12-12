import { EventEmitter } from "node:events";
import { PassThrough, type Writable } from "node:stream";
import type { SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import type { AgentProcess, ProcessExit } from "./agent-process.ts";

export const maxLine = 8 * 1024 * 1024;

const outputBufferBytes = 1024 * 1024;

type DrivenProcess = Pick<AgentProcess, "stdin" | "close" | "pauseOutput" | "resumeOutput">;

export class SdkProcess implements SpawnedProcess {
  readonly stdin: Writable;
  readonly stdout = new PassThrough({ highWaterMark: outputBufferBytes });
  #events = new EventEmitter();
  #agent: DrivenProcess;
  #draining = false;
  #killed = false;
  #exitCode: number | null = null;
  #signalCode: NodeJS.Signals | null = null;

  constructor(agent: DrivenProcess) {
    this.stdin = agent.stdin;
    this.#agent = agent;
  }

  /** Pauses the agent's output while the Agent SDK has more to read than the buffer holds. */
  writeLine(line: string): void {
    if (this.stdout.write(`${line}\n`) || this.#draining) return;
    this.#draining = true;
    this.#agent.pauseOutput();
    this.stdout.once("drain", () => {
      this.#draining = false;
      this.#agent.resumeOutput();
    });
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
    void this.#agent.close();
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
