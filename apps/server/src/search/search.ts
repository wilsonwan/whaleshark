import { windowsFiles } from "../private-files.ts";
import { Worker } from "node:worker_threads";
import { errorCode, type Params, type Result } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { programBeside } from "../paths.ts";
import type { SessionClock } from "../timeline.ts";
import type { Found } from "./searcher.ts";

export type SearchRequest =
  | ({ op: "find"; id: number } & Params<"sessions.search">)
  | { op: "refresh" };

export interface SearchReply {
  id: number;
  found: Found;
}

export const searchProgramPath = programBeside(import.meta.url, "search-program");

/** The start of the server is left to its other work. */
const firstReadMs = 20_000;
const startAgainMs = 60_000;
const answerMs = 15_000;
const maxHeapMb = 256;
const cannotSearch = "Cannot search the conversations now";

export interface SearchOptions {
  dataDir: string;
  clock: SessionClock;
  log: (line: string) => void;
  /** Reads sessions as `sessions.get` does. */
  sessions: (ids: string[]) => Pick<Result<"sessions.get">, "epoch" | "sessions">;
  epoch: () => string;
}

interface Waiting {
  resolve: (found: Found) => void;
  reject: (error: Error) => void;
  timer: unknown;
}

/**
 * Finds words inside conversations. All of its work runs in a thread of its own, on connections of
 * its own to the databases, so that it never holds up the server.
 */
export class ConversationSearch {
  #options: SearchOptions;
  #thread: Worker | undefined;
  #waiting = new Map<number, Waiting>();
  #lastId = 0;
  #failedAt = -Infinity;
  #first?: NodeJS.Timeout;
  #closed = false;

  constructor(options: SearchOptions) {
    this.#options = options;
    if (!windowsFiles()) this.#first = setTimeout(() => this.#started(), firstReadMs).unref();
  }

  async find(params: Params<"sessions.search">): Promise<Result<"sessions.search">> {
    const { places, complete } = await this.#ask(params);
    if (places.length === 0)
      return { epoch: this.#options.epoch(), places, sessions: [], complete };
    const { epoch, sessions } = this.#options.sessions(places.map(({ session }) => session));
    const known = new Set(sessions.map(({ id }) => id));
    return {
      epoch,
      places: places.filter(({ session }) => known.has(session)),
      sessions,
      complete,
    };
  }

  /** Makes the index follow the database now, such as after sessions were deleted. */
  refresh(): void {
    this.#started()?.postMessage({ op: "refresh" } satisfies SearchRequest);
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#first);
    this.#refuseWaiting();
    await this.#thread?.terminate();
  }

  #ask(params: Params<"sessions.search">): Promise<Found> {
    const thread = this.#started();
    if (!thread) throw new MethodError(errorCode.failed, cannotSearch);
    const id = ++this.#lastId;
    return new Promise((resolve, reject) => {
      const timer = this.#options.clock.setTimeout(() => {
        this.#waiting.delete(id);
        reject(new MethodError(errorCode.timedOut, cannotSearch));
      }, answerMs);
      this.#waiting.set(id, { resolve, reject, timer });
      thread.postMessage({ op: "find", id, ...params } satisfies SearchRequest);
    });
  }

  #started(): Worker | undefined {
    if (this.#closed || windowsFiles()) return undefined;
    const { clock, dataDir, log } = this.#options;
    if (this.#thread || clock.now() - this.#failedAt < startAgainMs) return this.#thread;
    const thread = new Worker(searchProgramPath, {
      workerData: { dataDir },
      resourceLimits: { maxOldGenerationSizeMb: maxHeapMb },
    });
    thread.unref();
    thread.on("message", ({ id, found }: SearchReply) => {
      const waiting = this.#waiting.get(id);
      if (!waiting) return;
      this.#waiting.delete(id);
      clock.clearTimeout(waiting.timer);
      waiting.resolve(found);
    });
    thread.on("error", (error) => {
      log(
        `The search of conversations stopped: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    thread.on("exit", () => {
      this.#thread = undefined;
      this.#failedAt = clock.now();
      this.#refuseWaiting();
    });
    this.#thread = thread;
    return thread;
  }

  #refuseWaiting() {
    for (const { reject, timer } of this.#waiting.values()) {
      this.#options.clock.clearTimeout(timer);
      reject(new MethodError(errorCode.failed, cannotSearch));
    }
    this.#waiting.clear();
  }
}
