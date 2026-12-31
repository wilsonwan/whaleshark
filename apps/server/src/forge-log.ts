import { errorCode, type ParsedParams } from "@whaleshark/protocol";
import type { ForgeRequest, Forges } from "./forge.ts";
import { LogCache } from "./forge-log-cache.ts";
import { logRange, logSearch } from "./forge-log-lines.ts";
import { LogTail, linesThatMatter } from "./forge-log-end.ts";
import { logDeadlineMs, logTimeout } from "./forge-log-stream.ts";
import { resolveForge } from "./forge-read.ts";
import { MethodError } from "./method-error.ts";
import type { Call } from "./methods.ts";
import { repositoryKey } from "./repository-key.ts";
import type { SessionClock } from "./timeline.ts";

type LogMethod = "forge.log" | "forge.logSearch" | "forge.logEnd";
type LogContext = Parameters<LogCache["use"]>[0];

export class ForgeLogs {
  #forges: Forges;
  #clock: SessionClock;
  #cache: LogCache;
  #active = new Set<Promise<unknown>>();
  #next = 0;

  constructor(forges: Forges, clock: SessionClock, dataDir: string, uid: number | undefined) {
    this.#forges = forges;
    this.#clock = clock;
    this.#cache = new LogCache(dataDir, uid);
  }

  async close() {
    await Promise.allSettled(this.#active);
    this.#cache.close();
  }

  readonly handlers = {
    "forge.log": (
      params: ParsedParams<"forge.log"> & { signal?: AbortSignal; expectedRepo?: string },
      call?: Call,
    ) =>
      this.#run(params, call, (context) =>
        this.#cache.use(context, (file, index, valid) =>
          logRange(file, index, params.from, params.count, valid),
        ),
      ),
    "forge.logSearch": (params: ParsedParams<"forge.logSearch">, call?: Call) =>
      this.#run(params, call, (context) =>
        this.#cache.use(context, (file, index, valid) =>
          logSearch(file, index, params.text, valid, this.#clock),
        ),
      ),
    "forge.logEnd": (params: ParsedParams<"forge.logEnd">, call?: Call) =>
      this.#run(params, call, (context) => this.#end(context)),
  };

  async #end({ forge, repo, job, request, check }: LogContext) {
    const tail = new LogTail();
    await forge.downloadLog(
      repo,
      job,
      async (chunk) => {
        check();
        tail.push(chunk);
      },
      request,
    );
    check();
    const { lines, total } = tail.lines();
    return linesThatMatter(lines, total);
  }

  async #run<T>(
    params: ParsedParams<LogMethod> & { signal?: AbortSignal; expectedRepo?: string },
    call: Call | undefined,
    work: (context: LogContext) => Promise<T>,
  ) {
    const request = this.#forges.request();
    const controller = new AbortController();
    const stream = "forge.log/" + this.#next++;
    call?.subscribe(stream, () =>
      controller.abort(
        new MethodError(errorCode.forgeFailed, "Reading the job log was cancelled."),
      ),
    );
    request.signal = AbortSignal.any([
      request.signal,
      controller.signal,
      ...(params.signal ? [params.signal] : []),
    ]);
    const timer = this.#clock.setTimeout(() => controller.abort(logTimeout()), logDeadlineMs);
    const reading = this.#open(params, request).then(work);
    this.#active.add(reading);
    try {
      return await reading;
    } finally {
      this.#active.delete(reading);
      this.#clock.clearTimeout(timer);
      call?.unsubscribe(stream);
    }
  }

  async #open(
    params: ParsedParams<LogMethod> & { signal?: AbortSignal; expectedRepo?: string },
    request: ForgeRequest,
  ): Promise<LogContext> {
    const { forge, repo } = await resolveForge(this.#forges, params.target, request);
    if (params.expectedRepo && repositoryKey(repo) !== params.expectedRepo)
      throw new MethodError(errorCode.forgeConflict, "The repository changed.");
    const refresh = "refresh" in params && !!params.refresh;
    request.signal.throwIfAborted();
    const account = await forge.account(request, refresh);
    request.signal.throwIfAborted();
    if (account.state !== "signed-in")
      throw new MethodError(
        account.state === "unavailable" ? errorCode.forgeUnavailable : errorCode.forgeSignedOut,
        account.message,
      );
    const end = request.startedAt + logDeadlineMs;
    const check = () => {
      forge.cache.checkLimit();
      if (this.#clock.now() >= end) throw logTimeout();
    };
    check();
    return { forge, repo, login: account.login, job: params.job, request, refresh, check };
  }
}
