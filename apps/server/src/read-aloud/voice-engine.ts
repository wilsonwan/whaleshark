import { fork, type ChildProcess } from "node:child_process";
import type { EngineState } from "@whaleshark/protocol";
import { messageText } from "../dictation/message-text.ts";
import { programs, type Programs } from "../program.ts";
import { programBeside } from "../paths.ts";
import type { FakeVoiceScript } from "./fake-voice.ts";
import type { VoicePaths } from "./voice-backend.ts";

export const voiceProgramPath = programBeside(import.meta.url, "voice-program");

/** How long the voice's process lives after its last call. */
export const voiceIdleMs = 5 * 60_000;
export const voiceLoadLimitMs = 60_000;
/** A call has this long, or this many times the length of its text in milliseconds. */
export const voiceCallLimitMs = 30_000;
export const voiceCallMsPerCharacter = 200;

export type VoiceProgram = { backend: "real" } | { backend: "fake"; script: FakeVoiceScript };

type VoiceRequestBody =
  | { op: "load"; paths: VoicePaths }
  | { op: "speak"; text: string; voice: string; speed: number };
export type VoiceRequest = VoiceRequestBody & { id: number };

type Reply =
  | { id: number; ok: true; pcm?: Int16Array }
  | { id: number; ok: false; message: string };

export interface VoiceEngineOptions {
  system?: Programs;
  program: () => VoiceProgram;
  log: (line: string) => void;
  onState: (state: EngineState) => void;
  idleMs?: number;
}

interface Call {
  id: number;
  resolve: (reply: Reply) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Live {
  child: ChildProcess;
  ready: Promise<void>;
  loaded: Promise<void> | undefined;
  calls: Map<number, Call>;
  stderr: string;
  closing: boolean;
  ended: boolean;
}

export class VoiceError extends Error {}

/**
 * The environment of the voice's process. The dynamic loader reads `LD_LIBRARY_PATH` only when a
 * process starts, and searches it before the add-on's own folder, which in the bundle holds no
 * runtime.
 */
export function voiceEnvironment(
  env: NodeJS.ProcessEnv,
  runtime: string | undefined,
): NodeJS.ProcessEnv {
  if (runtime === undefined) return env;
  const paths = [runtime, ...(env.LD_LIBRARY_PATH ? [env.LD_LIBRARY_PATH] : [])];
  return { ...env, LD_LIBRARY_PATH: paths.join(":") };
}

/**
 * The voice runs in a child process, started at the first call and ended when idle, on `close`,
 * or when a call breaks its limit. Text goes to the child only, and is never logged.
 */
export class VoiceEngine {
  #options: VoiceEngineOptions;
  #live: Live | undefined;
  #lastId = 0;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: VoiceEngineOptions) {
    this.#options = options;
  }

  /** Samples at 24 kHz. Calls run one at a time, in order. An aborted call that waits is dropped. */
  speak(
    paths: VoicePaths,
    text: string,
    voice: string,
    speed: number,
    signal: AbortSignal,
  ): Promise<Int16Array> {
    const run = this.#queue.then(async () => {
      signal.throwIfAborted();
      clearTimeout(this.#idle);
      try {
        const live = await this.#loaded(paths);
        const limit = Math.max(voiceCallLimitMs, text.length * voiceCallMsPerCharacter);
        const reply = await this.#call(live, { op: "speak", text, voice, speed }, limit);
        if (!reply.ok) throw new VoiceError(reply.message);
        return reply.pcm ?? new Int16Array(0);
      } finally {
        this.#armIdle();
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  /** Ends the process, failing every call that waits. */
  close(): void {
    clearTimeout(this.#idle);
    const live = this.#live;
    if (!live) return;
    live.closing = true;
    this.#end(live, "The voice was closed");
    live.child.kill();
  }

  #armIdle() {
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => {
      if (this.#live) this.#options.log("Closed the read-aloud voice after it was idle");
      this.close();
    }, this.#options.idleMs ?? voiceIdleMs);
    this.#idle.unref?.();
  }

  async #loaded(paths: VoicePaths): Promise<Live> {
    const live = this.#live ?? this.#start(paths);
    await live.ready;
    if (!live.loaded) {
      this.#options.onState({ state: "loading" });
      const began = Date.now();
      live.loaded = this.#call(live, { op: "load", paths }, voiceLoadLimitMs).then((reply) => {
        if (reply.ok) {
          this.#options.log(`Loaded the read-aloud voice in ${Date.now() - began} ms`);
          this.#options.onState({ state: "ready" });
          return;
        }
        this.close();
        this.#options.log(`Could not load the read-aloud voice: ${reply.message}`);
        this.#options.onState({ state: "failed", message: reply.message });
        throw new VoiceError(reply.message);
      });
    }
    await live.loaded;
    return live;
  }

  #start(paths: VoicePaths): Live {
    const program = this.#options.program();
    const args = program.backend === "real" ? ["real"] : ["fake", JSON.stringify(program.script)];
    this.#options.onState({ state: "starting" });
    const child = fork(voiceProgramPath, args, {
      ...((this.#options.system ?? programs).windows && { windowsHide: true }),
      serialization: "advanced",
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      execArgv: [],
      env: voiceEnvironment(process.env, paths.runtime),
    });
    let ready!: () => void;
    let failed!: (error: Error) => void;
    const live: Live = {
      child,
      ready: new Promise<void>((resolve, reject) => {
        ready = resolve;
        failed = reject;
      }),
      loaded: undefined,
      calls: new Map(),
      stderr: "",
      closing: false,
      ended: false,
    };
    live.ready.catch(() => {});
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      live.stderr = (live.stderr + chunk).slice(-500);
    });
    child.on("message", (message: { ready: true } | Reply) => {
      if ("ready" in message) return ready();
      const call = live.calls.get(message.id);
      if (!call) return;
      live.calls.delete(message.id);
      clearTimeout(call.timer);
      call.resolve(message);
    });
    child.on("error", (error) => failed(error));
    child.on("exit", (code, signal) => {
      const reason = `The voice process ended (${signal ?? `code ${code}`})`;
      failed(new VoiceError(reason));
      if (live.ended) return;
      this.#end(live, reason);
      if (!live.closing) {
        const detail = messageText(live.stderr.trim().split("\n").at(-1) ?? "", 300);
        this.#options.log(`${reason}${detail ? `: ${detail}` : ""}`);
        this.#options.onState({ state: "failed", message: reason });
      }
    });
    this.#live = live;
    return live;
  }

  #end(live: Live, message: string) {
    if (live.ended) return;
    live.ended = true;
    if (this.#live === live) this.#live = undefined;
    if (live.closing) this.#options.onState({ state: "stopped" });
    for (const call of live.calls.values()) {
      clearTimeout(call.timer);
      call.resolve({ id: call.id, ok: false, message });
    }
    live.calls.clear();
  }

  #call(live: Live, request: VoiceRequestBody, limit: number): Promise<Reply> {
    const id = ++this.#lastId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#options.log("The read-aloud voice took too long, so its process was ended");
        live.child.kill();
      }, limit);
      live.calls.set(id, { id, resolve, timer });
      live.child.send({ ...request, id });
    });
  }
}
