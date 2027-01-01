import { bestEffort } from "../best-effort.ts";
import { fork, type ChildProcess } from "node:child_process";
import { basename } from "node:path";
import { serialize } from "node:v8";
import { describeExit } from "../agent-process.ts";
import { osReason } from "../exit.ts";
import { quote } from "../log.ts";
import { programs, type Programs } from "../program.ts";
import { programBeside } from "../paths.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import {
  maxReplyBytes,
  parseChildMessage,
  type EngineRequestBody,
  type ReplyOp,
  type ReplyResults,
} from "./engine-messages.ts";
import type { FakeScript } from "./fake-backend.ts";
import { messageText } from "./message-text.ts";
import { LineRateLimiter, LineReader, maxOutputLine } from "./output-lines.ts";
import {
  EngineClosed,
  EngineError,
  type EngineDevice,
  type SpeechTask,
  type Transcript,
  type EngineErrorCode,
  type EngineSystem,
  type LoadedModel,
  type ModelPaths,
  type PreviewText,
  type SpeechEngine,
  type TranscribeOptions,
} from "./speech-engine.ts";

export const engineProgramPath = programBeside(import.meta.url, "engine-program");

export const startLimitMs = 30_000;
export const loadCpuLimitMs = 120_000;
export const loadGpuLimitMs = 60_000;
/** A transcription has this long or `transcribeAudioFactor` times its audio, whichever is longer. */
export const transcribeMinLimitMs = 30_000;
export const transcribeAudioFactor = 3;
/** The limit of voice detection and of every preview call. */
export const callLimitMs = 10_000;
export const closeGraceMs = 5000;

const maxEngineMessage = 300;
const maxExitMessage = 500;
const samplesPerMs = 16;

export type EngineProgram = { backend: "real" } | { backend: "fake"; script: FakeScript };

export interface ChildEngineOptions {
  system?: Programs;
  /** Called each time a child is started, so that the program can differ from one start to the next. */
  program: () => EngineProgram;
  clock?: SessionClock;
  log: (line: string) => void;
  /** Called with a message for people when a child ends without being asked: it crashed or broke a limit. */
  onExit?: (message: string) => void;
}

interface Job {
  id: number;
  body: EngineRequestBody;
  limit: (system: EngineSystem) => number;
  timer?: unknown;
  resolve: (result: unknown) => void;
  reject: (error: EngineError) => void;
}

interface Live {
  process: ChildProcess;
  pid: number | undefined;
  system: EngineSystem | undefined;
  ready: Deferred<EngineSystem>;
  queue: Job[];
  current: Job | undefined;
  lastId: number;
  startTimer: unknown;
  closeTimer: unknown;
  closing: boolean;
  failure: EngineError | undefined;
  readers: LineReader[];
  limiter: LineRateLimiter;
  ended: Deferred<void>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolveWith, rejectWith) => {
    resolve = resolveWith;
    reject = rejectWith;
  });
  return { promise, resolve, reject };
}

function notRunning(): EngineError {
  return new EngineError("engine_failed", "The speech engine is not running");
}

/**
 * The child starts at the first `describe` or `load` and ends at `close`, or when it crashes or
 * breaks a limit. Requests run one at a time, in order.
 */
export class ChildEngine implements SpeechEngine {
  #options: ChildEngineOptions;
  #clock: SessionClock;
  #live: Live | undefined;
  #closing: Promise<void> | undefined;
  #shut = false;

  constructor(options: ChildEngineOptions) {
    this.#options = options;
    this.#clock = options.clock ?? systemSessionClock;
  }

  async describe(): Promise<EngineSystem> {
    if (this.#closing) await this.#closing;
    if (this.#shut) throw new EngineClosed();
    this.#live ??= this.#start();
    return this.#live.ready.promise;
  }

  async load(model: ModelPaths, device: EngineDevice): Promise<LoadedModel> {
    if (this.#closing) await this.#closing;
    if (this.#shut) throw new EngineClosed();
    this.#live ??= this.#start();
    const began = this.#clock.now();
    const loaded = await this.#call({ op: "load", model, device }, (system) =>
      device === "gpu" && system.gpu !== null ? loadGpuLimitMs : loadCpuLimitMs,
    );
    this.#options.log(
      `Loaded the speech model ${quote(basename(model.model), 200)} on the ${loaded.device} in ${this.#clock.now() - began} ms`,
    );
    return loaded;
  }

  async loadVoiceDetection(path: string): Promise<void> {
    if (this.#closing) await this.#closing;
    if (this.#shut) throw new EngineClosed();
    this.#live ??= this.#start();
    await this.#call({ op: "loadVoiceDetection", path }, () => loadCpuLimitMs);
  }

  detectVoice(pcm: Int16Array): Promise<Float32Array> {
    return this.#call({ op: "detectVoice", pcm: pcm }, () => callLimitMs);
  }

  resetVoice(): Promise<void> {
    return this.#call({ op: "resetVoice" }, () => callLimitMs);
  }

  transcribe(pcm: Int16Array, options: TranscribeOptions): Promise<Transcript> {
    const audioMs = pcm.length / samplesPerMs;
    const limit = Math.ceil(Math.max(transcribeMinLimitMs, transcribeAudioFactor * audioMs));
    return this.#call(
      { op: "transcribe", pcm, ...options, wordList: [...options.wordList] },
      () => limit,
    );
  }

  startPreview(options: SpeechTask = {}): Promise<void> {
    return this.#call({ op: "startPreview", ...options }, () => callLimitMs);
  }

  feedPreview(pcm: Int16Array): Promise<PreviewText> {
    return this.#call({ op: "feedPreview", pcm: pcm }, () => callLimitMs);
  }

  endPreview(): Promise<void> {
    return this.#call({ op: "endPreview" }, () => callLimitMs);
  }

  /** Asks the child to end, and gives it `SIGKILL` when it has not exited after `closeGraceMs`. */
  close(): Promise<void> {
    this.#closing ??= this.#close().finally(() => {
      this.#closing = undefined;
    });
    return this.#closing;
  }

  /** Closes the engine for good: every later call rejects with `EngineClosed` and starts no child. */
  shutDown(): Promise<void> {
    this.#shut = true;
    return this.close();
  }

  async #close(): Promise<void> {
    const live = this.#live;
    if (!live) return;
    this.#live = undefined;
    live.closing = true;
    this.#clearTimers(live);
    this.#rejectAll(live, new EngineClosed());
    bestEffort(() => {
      live.process.send({ id: 0, op: "close" }, () => {});
    });
    live.closeTimer = this.#clock.setTimeout(() => {
      this.#options.log(
        `The speech engine process ${live.pid} did not end within ${closeGraceMs / 1000} seconds of the close request, so it gets SIGKILL`,
      );
      live.process.kill("SIGKILL");
    }, closeGraceMs);
    await live.ended.promise;
  }

  #call<Op extends ReplyOp>(
    body: Extract<EngineRequestBody, { op: Op }>,
    limit: (system: EngineSystem) => number,
  ): Promise<ReplyResults[Op]> {
    const live = this.#live;
    if (!live) return Promise.reject(notRunning());
    return new Promise<ReplyResults[Op]>((resolve, reject) => {
      live.queue.push({
        id: ++live.lastId,
        body,
        limit,
        resolve: (result) => resolve(result as ReplyResults[Op]),
        reject,
      });
      this.#pump(live);
    });
  }

  #start(): Live {
    const { log } = this.#options;
    const program = this.#options.program();
    const args = program.backend === "real" ? ["real"] : ["fake", JSON.stringify(program.script)];
    const child = fork(engineProgramPath, args, {
      ...((this.#options.system ?? programs).windows && { windowsHide: true }),
      serialization: "advanced",
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      execArgv: [],
    });
    const pid = child.pid;
    const live: Live = {
      process: child,
      pid,
      system: undefined,
      ready: deferred<EngineSystem>(),
      queue: [],
      current: undefined,
      lastId: 0,
      startTimer: undefined,
      closeTimer: undefined,
      closing: false,
      failure: undefined,
      readers: [],
      limiter: new LineRateLimiter(
        this.#clock,
        (line) => log(line),
        (count) =>
          log(
            `The speech engine process ${pid} wrote ${count} more lines in the last minute, which are not logged`,
          ),
      ),
      ended: deferred<void>(),
    };
    live.ready.promise.catch(() => {});
    log(`Started the speech engine process ${pid}`);
    for (const [name, stream] of [
      ["stdout", child.stdout],
      ["stderr", child.stderr],
    ] as const) {
      const reader = new LineReader((line, cut) =>
        live.limiter.line(
          `The speech engine process ${pid} ${name}: ${quote(line, maxOutputLine)}${cut ? " (line cut)" : ""}`,
        ),
      );
      live.readers.push(reader);
      stream?.setEncoding("utf8").on("data", (text: string) => reader.push(text));
      stream?.on("error", () => {});
    }
    child.on("error", (error) =>
      log(`The speech engine process ${pid} reported: ${osReason(error)}`),
    );
    child.on("message", (message) => this.#onMessage(live, message));
    child.once("close", (code, signal) => this.#onClose(live, { code, signal }));
    live.startTimer = this.#clock.setTimeout(
      () =>
        this.#fail(live, `did not start within ${startLimitMs / 1000} seconds`, "engine_timeout"),
      startLimitMs,
    );
    return live;
  }

  #onMessage(live: Live, value: unknown): void {
    if (live.failure || live.closing) return;
    let bytes: number;
    try {
      bytes = serialize(value).byteLength;
    } catch {
      return this.#fail(live, "sent a message that cannot be read");
    }
    if (bytes > maxReplyBytes) return this.#fail(live, "sent a message over 1 MiB");
    const parsed = parseChildMessage(value);
    if (!parsed.ok) return this.#fail(live, `sent ${parsed.reason}`);
    const message = parsed.message;
    if (message.type === "ready") {
      if (live.system) return this.#fail(live, "sent ready twice");
      this.#clock.clearTimeout(live.startTimer);
      live.system = message.system;
      live.ready.resolve(message.system);
      this.#pump(live);
      return;
    }
    const job = live.current;
    if (!job || job.id !== message.id) return this.#fail(live, "sent a reply no request waits for");
    if (message.ok && message.op !== job.body.op) {
      return this.#fail(live, "sent a reply to another request");
    }
    this.#clock.clearTimeout(job.timer);
    live.current = undefined;
    if (message.ok) job.resolve(message.result);
    else {
      const reason =
        job.body.op === "transcribe"
          ? "The speech engine could not transcribe the audio"
          : messageText(message.message, maxEngineMessage);
      job.reject(new EngineError("engine_failed", reason));
    }
    this.#pump(live);
  }

  #pump(live: Live): void {
    if (!live.system || live.current || live.failure || live.closing) return;
    const job = live.queue.shift();
    if (!job) return;
    live.current = job;
    const limit = job.limit(live.system);
    job.timer = this.#clock.setTimeout(
      () =>
        this.#fail(
          live,
          `did not answer within ${Math.ceil(limit / 1000)} seconds`,
          "engine_timeout",
        ),
      limit,
    );
    try {
      live.process.send({ id: job.id, ...job.body }, (error) => {
        if (error) this.#fail(live, "cannot be reached");
      });
    } catch {
      this.#fail(live, "cannot be reached");
    }
  }

  #fail(live: Live, reason: string, code: EngineErrorCode = "engine_failed"): void {
    if (live.failure || live.closing) return;
    live.failure = new EngineError(code, `The speech engine ${reason}`);
    if (this.#live === live) this.#live = undefined;
    this.#clearTimers(live);
    this.#options.log(`The speech engine process ${live.pid} ${reason}, so it gets SIGKILL`);
    live.process.kill("SIGKILL");
  }

  #onClose(live: Live, exit: { code: number | null; signal: string | null }): void {
    this.#clearTimers(live);
    for (const reader of live.readers) reader.end();
    live.limiter.end();
    this.#options.log(`The speech engine process ${live.pid} ended with ${describeExit(exit)}`);
    if (this.#live === live) this.#live = undefined;
    if (!live.closing) {
      const error =
        live.failure ??
        new EngineError(
          "engine_failed",
          `The speech engine stopped unexpectedly: ${describeExit(exit)}`,
        );
      live.ready.reject(error);
      this.#rejectAll(live, error);
      this.#options.onExit?.(messageText(error.message, maxExitMessage));
    }
    live.ended.resolve();
  }

  #clearTimers(live: Live): void {
    this.#clock.clearTimeout(live.startTimer);
    this.#clock.clearTimeout(live.closeTimer);
    if (live.current) this.#clock.clearTimeout(live.current.timer);
  }

  #rejectAll(live: Live, error: EngineError): void {
    const jobs = live.current ? [live.current, ...live.queue] : live.queue;
    live.current = undefined;
    live.queue = [];
    for (const job of jobs) job.reject(error);
    live.ready.reject(error);
  }
}
