import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vite-plus/test";
import type { SessionClock } from "../timeline.ts";
import { ChildEngine, closeGraceMs, type EngineProgram } from "./child-engine.ts";
import type { FakeScript } from "./fake-backend.ts";
import type { ModelPaths } from "./speech-engine.ts";

export const modelPaths: ModelPaths = {
  model: "/models/fake.gguf",
  voiceDetection: "/models/vad.gguf",
};

export class TestClock implements SessionClock {
  time = 0;
  #timers = new Map<number, { at: number; callback: () => void }>();
  #next = 1;

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.#next++;
    this.#timers.set(id, { at: this.time + ms, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  advance(ms: number): void {
    const target = this.time + ms;
    for (;;) {
      let due: [number, { at: number; callback: () => void }] | undefined;
      for (const entry of this.#timers) {
        if (entry[1].at <= target && (!due || entry[1].at < due[1].at)) due = entry;
      }
      if (!due) break;
      this.#timers.delete(due[0]);
      this.time = Math.max(this.time, due[1].at);
      due[1].callback();
    }
    this.time = target;
  }

  get pending(): number {
    return this.#timers.size;
  }
}

export function tone(ms: number): Int16Array {
  return new Int16Array(ms * 16).fill(5000);
}

export function silence(ms: number): Int16Array {
  return new Int16Array(ms * 16);
}

export function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export function waitGone(pid: number): Promise<void> {
  return vi.waitFor(() => expect(isGone(pid)).toBe(true), { timeout: 10_000 });
}

export interface EngineHarness {
  engine: ChildEngine;
  clock: TestClock;
  logs: string[];
  exits: string[];
  pids: () => number[];
  kills: () => string[];
}

const harnesses: EngineHarness[] = [];

/** A child engine on the fake clock. `scripts` are used one per child started, the last one again. */
export function createHarness(...scripts: FakeScript[]): EngineHarness {
  const clock = new TestClock();
  const logs: string[] = [];
  const exits: string[] = [];
  let starts = 0;
  const engine = new ChildEngine({
    program: (): EngineProgram => ({
      backend: "fake",
      script: scripts[Math.min(starts++, scripts.length - 1)] as FakeScript,
    }),
    clock,
    log: (line) => logs.push(line),
    onExit: (message) => exits.push(message),
  });
  const harness: EngineHarness = {
    engine,
    clock,
    logs,
    exits,
    pids: () =>
      logs.flatMap((line) => {
        const match = /^Started the speech engine process (\d+)$/.exec(line);
        return match ? [Number(match[1])] : [];
      }),
    kills: () => logs.filter((line) => line.endsWith("so it gets SIGKILL")),
  };
  harnesses.push(harness);
  return harness;
}

export async function closeHarnesses(): Promise<void> {
  for (const harness of harnesses.splice(0)) {
    const closing = harness.engine.close();
    harness.clock.advance(closeGraceMs);
    await closing;
    for (const pid of harness.pids()) await waitGone(pid);
  }
}

export async function expectLimit(
  harness: EngineHarness,
  call: Promise<unknown>,
  limitMs: number,
): Promise<void> {
  const pid = harness.pids().at(-1) as number;
  call.catch(() => {});
  harness.clock.advance(limitMs - 1);
  expect(harness.kills()).toEqual([]);
  harness.clock.advance(1);
  expect(harness.kills()).toHaveLength(1);
  await expect(call).rejects.toMatchObject({ name: "EngineError", code: "engine_timeout" });
  await waitGone(pid);
  expect(harness.logs).toContain(`The speech engine process ${pid} ended with signal SIGKILL`);
}

export class StepServer {
  readonly path: string;
  #server: Server;
  #folder: string;
  #waiting: Socket[] = [];
  #calls = new WeakMap<Socket, string>();
  #watchers: ((socket: Socket) => void)[] = [];

  private constructor(folder: string, server: Server) {
    this.#folder = folder;
    this.#server = server;
    this.path = join(folder, "steps");
    server.on("connection", (socket) => {
      socket.on("error", () => {});
      socket.once("data", (data: Buffer) => {
        this.#calls.set(socket, data.toString("utf8"));
        const watcher = this.#watchers.shift();
        if (watcher) watcher(socket);
        else this.#waiting.push(socket);
      });
    });
  }

  static async start(): Promise<StepServer> {
    const folder = await mkdtemp(join(tmpdir(), "ws-steps-"));
    const server = createServer();
    const steps = new StepServer(folder, server);
    await new Promise<void>((resolve) => server.listen(steps.path, resolve));
    return steps;
  }

  waiting(): Promise<Socket> {
    const socket = this.#waiting.shift();
    if (socket) return Promise.resolve(socket);
    return new Promise((resolve) => this.#watchers.push(resolve));
  }

  /** The name of the call a waiting socket stands for, such as `detectVoice`. */
  callOf(socket: Socket): string {
    return this.#calls.get(socket) ?? "";
  }

  release(socket: Socket): void {
    socket.write("g");
  }

  async stop(): Promise<void> {
    this.#server.close();
    await rm(this.#folder, { recursive: true, force: true });
  }
}
