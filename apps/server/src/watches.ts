import type { DatabaseSync } from "node:sqlite";
import { errorCode, type ParsedParams, type Result } from "@whaleshark/protocol";
import type { Sessions } from "./sessions.ts";
import type { StoredPullRequest } from "./session-store.ts";
import type { SessionClock } from "./timeline.ts";
import type { Forges } from "./forge.ts";
import type { ForgeLogs } from "./forge-log.ts";
import { repositoryKey } from "./forge-cache.ts";
import { RateLimit } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";
import { quote } from "./log.ts";
import type { PullRequests } from "./pull-requests.ts";
import {
  activeWatches,
  getWatch,
  saveWatch,
  sameLink,
  full,
  outstanding,
  eligible,
  observe,
  updateHead,
  stop,
  type Watch,
} from "./watch-state.ts";
import { message } from "./watch-message.ts";

type Params = ParsedParams<"pullRequests.watch">;
interface Options {
  db: DatabaseSync;
  sessions: Sessions;
  clock: SessionClock;
  forges: Forges;
  logs: ForgeLogs;
  pullRequests: PullRequests;
  log: (line: string) => void;
  fail: (error: unknown) => void;
}
const closed = () =>
  new MethodError(
    errorCode.pullRequestClosed,
    "This pull request is merged or closed, so it cannot be watched.",
  );
const conflict = () =>
  new MethodError(
    errorCode.forgeConflict,
    "The linked pull request or watch changed. Read it again.",
  );
export function offset(id: string, used: Set<number>) {
  let value = 0;
  for (const c of id) value = (31 * value + c.codePointAt(0)!) % 60;
  while (used.has(value)) value = (value + 1) % 60;
  return value;
}
export function nextCheck(now: number, second: number) {
  return now + 60000 - ((now - second * 1000 + 60000) % 60000);
}
export function pause(w: Watch, error: MethodError, now: number) {
  if (error instanceof RateLimit) {
    w.pause = { reason: "rate-limited", until: error.until + w.offset * 1000 };
    return;
  }
  const signed = error.code === errorCode.forgeSignedOut;
  const delay =
    signed || error.code === errorCode.forgeUnavailable
      ? 10
      : Math.min(15, 2 ** Math.min(4, w.retries++));
  w.pause = { reason: signed ? "signed-out" : "unavailable", until: now + delay * 60000 };
}
function repository(link: StoredPullRequest) {
  const { owner, name } = link.repository;
  return { forge: "github" as const, owner, name };
}
export class Watches {
  #o: Options;
  #timer?: unknown;
  #due = new Map<string, number>();
  #busy = new Map<string, AbortController>();
  #waiting = new Set<AbortController>();
  #version = new Map<string, number>();
  #closed = false;
  constructor(options: Options) {
    this.#o = options;
    const { sessions, db, pullRequests } = options;
    pullRequests.watchReading = (id) => {
      const link = sessions.pullRequest(id);
      return {
        linkedRepository: link ? repository(link) : null,
        watch: link ? full(getWatch(db, id)) : null,
      };
    };
    pullRequests.onRefresh = (id) => this.#cancelRead(id);
    sessions.onWatchLink = (id, link) => {
      const old = sessions.pullRequest(id);
      const w = getWatch(db, id);
      if (!old || !sameLink(old, link)) {
        this.#bump(id);
        return () => {
          saveWatch(db, id);
          if (w && !w.stopped && old) {
            const n = old.pullRequest.number;
            const change =
              n === link.pullRequest.number
                ? "a different repository"
                : "#" + link.pullRequest.number;
            this.#notices.set(
              id,
              `Stopped watching #${n}: this session is now linked to ${change}.`,
            );
          }
        };
      }
      const state = link.pullRequest.state;
      return () => {
        if (!w) return;
        if (!w.stopped) updateHead(w, link.pullRequest.headCommit);
        if (!w.stopped && (state === "closed" || state === "merged")) {
          stop(w, state);
          this.#notices.set(id, this.#notice(link, w));
          this.#bump(id);
        }
        saveWatch(db, id, w);
      };
    };
    sessions.onWatchChange = (id, archived) => {
      if (archived) this.#log(id, "archived");
      this.#cancelRead(id);
      const notice = this.#notices.get(id);
      if (notice) {
        this.#notices.delete(id);
        sessions.addNotice(id, notice);
        this.#log(id, "stopped");
      }
      const w = getWatch(db, id);
      if (!w || w.stopped) {
        this.#cancel(id);
        this.#bump(id);
        this.#due.delete(id);
        this.#arm();
      }
    };
  }
  #notices = new Map<string, string>();
  #notice(link: StoredPullRequest, w: Watch) {
    return (
      "Stopped watching #" +
      link.pullRequest.number +
      ": " +
      (w.stopped === "five-wakes"
        ? "five wakes in a row did not fix it. Turn watching on again to continue."
        : "it was " + w.stopped + ".")
    );
  }
  #log(id: string, reason: string, count = 0) {
    this.#o.log("Watch session " + quote(id, 200) + " " + reason + " count=" + count);
  }
  #bump(id: string) {
    this.#version.set(id, (this.#version.get(id) ?? 0) + 1);
  }
  #cancelRead(id: string) {
    const busy = this.#busy.get(id);
    if (busy && !this.#waiting.has(busy)) this.#cancel(id);
  }
  #cancel(id: string) {
    this.#busy.get(id)?.abort(conflict());
  }
  load() {
    const { db, clock, sessions } = this.#o;
    for (const { session, watch } of activeWatches(db)) {
      if (watch.pause?.reason === "rate-limited") {
        const link = sessions.pullRequest(session);
        if (link)
          this.#o.forges
            .provider(link.forge)
            .restoreRateLimit(watch.pause.until - watch.offset * 1000);
      }
      if (watch.last?.turn !== undefined) {
        watch.last.turn = undefined;
        saveWatch(db, session, watch);
      }
      this.#due.set(session, watch.pause?.until ?? nextCheck(clock.now(), watch.offset));
    }
    this.#arm();
  }
  close() {
    this.#closed = true;
    if (this.#timer !== undefined) this.#o.clock.clearTimeout(this.#timer);
    for (const id of this.#busy.keys()) this.#cancel(id);
    this.#busy.clear();
    this.#due.clear();
  }
  #arm() {
    const { clock, fail } = this.#o;
    if (this.#timer !== undefined) clock.clearTimeout(this.#timer);
    if (this.#closed || !this.#due.size) return;
    const now = clock.now();
    let first = Infinity;
    for (const [id, due] of this.#due) {
      const w = getWatch(this.#o.db, id);
      if (!w || w.stopped) {
        this.#due.delete(id);
        continue;
      }
      if (due - now > 60000 && !w.pause) this.#due.set(id, nextCheck(now, w.offset));
      first = Math.min(first, this.#due.get(id)!);
    }
    if (first === Infinity) return;
    this.#timer = clock.setTimeout(
      () => {
        this.#timer = undefined;
        if (this.#closed) return;
        try {
          for (const [id, due] of this.#due) {
            if (due > clock.now()) continue;
            this.#due.delete(id);
            if (!this.#busy.has(id)) void this.#check(id).catch(fail);
          }
          this.#arm();
        } catch (error) {
          fail(error);
        }
      },
      Math.max(0, Math.min(60000, first - now)),
    );
  }
  target(id: string) {
    const link = this.#o.sessions.pullRequest(id);
    if (!link)
      throw new MethodError(
        errorCode.notFound,
        "This session has no linked pull request. Link one with pull_request_link first.",
      );
    return {
      repository: repository(link),
      number: link.pullRequest.number,
      title: link.pullRequest.title,
      version: this.#version.get(id) ?? 0,
    };
  }
  async change(params: Params, approval?: string, version?: number) {
    const { session: id, on, number } = params;
    const { sessions, db, clock } = this.#o;
    const current = this.target(id);
    if (
      this.#closed ||
      (version !== undefined && version !== current.version) ||
      current.number !== number ||
      current.repository.forge !== params.repository.forge ||
      current.repository.owner.toLowerCase() !== params.repository.owner.toLowerCase() ||
      current.repository.name.toLowerCase() !== params.repository.name.toLowerCase()
    )
      throw conflict();
    const prior = getWatch(db, id);
    if (!on) {
      this.#cancel(id);
      this.#bump(id);
      this.#due.delete(id);
      saveWatch(db, id);
      sessions.publishWatch(id);
      if (approval && prior && !prior.stopped)
        sessions.addNotice(id, "Stopped watching #" + number + " at the agent's request.");
      if (prior) this.#log(id, "off");
      this.#arm();
      return { watch: null };
    }
    if (sessions.isArchived(id))
      throw new MethodError(errorCode.sessionArchived, "The session is archived.");
    const link = sessions.pullRequest(id)!;
    if (["merged", "closed"].includes(link.pullRequest.state)) throw closed();
    const active = activeWatches(db);
    const previous = prior && !prior.stopped ? prior : undefined;
    if (!previous && active.length >= 20)
      throw new MethodError(
        errorCode.limitReached,
        "At most 20 pull requests can be watched at once on this connection.",
      );
    const w: Watch = previous ?? {
      offset: offset(id, new Set(active.map((a) => a.watch.offset))),
      since: clock.now(),
      wakes: 0,
      failed: [],
      cursor: null,
      events: [],
      dropped: 0,
      more: false,
      missing: false,
      retries: 0,
    };
    w.since = clock.now();
    w.approval = approval;
    w.wakes = 0;
    this.#cancel(id);
    this.#bump(id);
    this.#due.delete(id);
    saveWatch(db, id, w);
    sessions.publishWatch(id);
    await this.#check(id);
    const result = getWatch(db, id);
    if (result?.stopped === "closed" || result?.stopped === "merged") throw closed();
    return { watch: full(result) };
  }
  async #check(id: string) {
    const { db, sessions, clock, forges, pullRequests, fail } = this.#o;
    const old = getWatch(db, id);
    const link = sessions.pullRequest(id);
    if (!old || old.stopped || !link || this.#closed) return;
    const controller = new AbortController();
    this.#busy.set(id, controller);
    const { signal } = controller;
    const forge = forges.provider(link.forge);
    const request = forges.request();
    request.signal = AbortSignal.any([signal, request.signal]);
    request.scrub = (value) => sessions.scrubCheck(id, value);
    let delivering = false;
    let unsubscribe: (() => void) | undefined;
    const finish = () => {
      unsubscribe?.();
      if (this.#closed || this.#busy.get(id) !== controller) return;
      this.#busy.delete(id);
      const current = getWatch(db, id);
      if (!this.#closed && current && !current.stopped)
        this.#due.set(
          id,
          current.pause && current.pause.until > clock.now()
            ? current.pause.until
            : nextCheck(clock.now(), current.offset),
        );
      this.#arm();
    };
    try {
      this.#waiting.add(controller);
      try {
        await pullRequests.beforeWatch(id, signal);
      } finally {
        this.#waiting.delete(controller);
      }
      if (signal.aborted) return;
      const current = sessions.pullRequest(id);
      if (!current || !sameLink(link, current)) return;
      const baseline = getWatch(db, id)!;
      if (baseline.pause?.reason === "rate-limited" && baseline.pause.until > clock.now()) {
        forge.cache.checkLimit();
        return;
      }
      const account = await forge.account(
        request,
        old.pause?.reason === "signed-out" || old.pause?.reason === "unavailable",
      );
      if (signal.aborted) return;
      if (account.state !== "signed-in")
        throw new MethodError(
          account.state === "signed-out" ? errorCode.forgeSignedOut : errorCode.forgeUnavailable,
          account.message,
        );
      const login = account.login;
      if (forge.cache.login !== login) return;
      unsubscribe = forge.cache.onInvalidate((repo, reason) => {
        if (!repo) controller.abort(reason ?? conflict());
      });
      const read = await forge.watchState(
        link.repository,
        link.pullRequest.number,
        baseline.account && baseline.account !== login ? null : baseline.cursor,
        request,
      );
      if (signal.aborted || forge.cache.login !== login) return;
      const w = getWatch(db, id)!;
      if (w.account && w.account !== login) {
        const pending = new Set(w.events.filter((e) => e.kind === "failure").map((e) => e.id));
        w.failed = w.failed.filter((id) => !pending.has(id));
        w.events = [];
        w.cursor = null;
      }
      w.account = login;
      const added = observe(w, read, !outstanding(old));
      if (added === "overflow") {
        w.overflow = true;
        saveWatch(db, id, w);
        throw new MethodError(errorCode.forgeFailed, "Too many failed checks.");
      }
      w.pause = undefined;
      w.retries = 0;
      sessions.link(
        id,
        {
          ...current,
          pullRequest: {
            ...read.pull,
            linkedBy: current.pullRequest.linkedBy,
            checkedAt: clock.now(),
          },
        },
        w,
      );
      pullRequests.watchRead(id);
      if (w.stopped) {
        this.#bump(id);
        sessions.addNotice(id, this.#notice(link, w));
        this.#log(id, w.stopped);
        return;
      }
      if (added) this.#log(id, "events", added);
      if (!eligible(w, clock.now()) || !sessions.watchReady(id)) return;
      delivering = true;
      void this.#deliver(id, link, w, signal).finally(finish).catch(fail);
    } catch (error) {
      if (
        signal.aborted &&
        !(
          error instanceof MethodError &&
          error.code === errorCode.forgeSignedOut &&
          signal.reason === error &&
          this.#busy.get(id) === controller &&
          !this.#closed &&
          getWatch(db, id)
        )
      )
        return;
      if (!(error instanceof MethodError)) throw error;
      const w = getWatch(db, id)!;
      const notify = !w.pause;
      pause(w, error, clock.now());
      saveWatch(db, id, w);
      sessions.publishWatch(id);
      if (notify) {
        const { reason, until } = w.pause!;
        sessions.addNotice(
          id,
          `Paused watching #${link.pullRequest.number}: ${reason}. Next try at ${new Date(until).toLocaleString("en-GB")}.`,
        );
        this.#log(id, reason);
      }
    } finally {
      if (!delivering) finish();
    }
  }
  async #deliver(id: string, link: StoredPullRequest, w: Watch, signal: AbortSignal) {
    const { sessions, db, clock, logs, forges } = this.#o;
    const number = link.pullRequest.number;
    const pages = new Map<string, Result<"forge.log">>();
    const check = () => {
      if (signal.aborted || this.#closed) throw conflict();
      const current = getWatch(db, id);
      if (
        !current ||
        !eligible(current, clock.now()) ||
        current.wakes !== w.wakes ||
        !sessions.watchReady(id) ||
        forges.provider(link.forge).cache.login !== w.account
      )
        throw conflict();
    };
    try {
      for (const event of w.events.filter((e) => e.kind === "failure").slice(0, 3)) {
        check();
        if (!event.job) continue;
        try {
          pages.set(
            event.id,
            await logs.handlers["forge.log"]({
              target: { session: id },
              job: event.job,
              from: -40,
              count: 40,
              signal,
              expectedRepo: repositoryKey(link.repository),
            }),
          );
        } catch (error) {
          if (!(error instanceof MethodError) && !signal.aborted) throw error;
        }
      }
      check();
      const text = message(w, number, pages, (value, options) =>
        sessions.scrubCheck(id, value, false, options),
      );
      await sessions.reportWatch(id, text, {
        number: String(number),
        check,
        accepted: (entry, turn) => {
          check();
          w.last = {
            at: clock.now(),
            head: w.head!,
            failure: w.events.some((e) => e.kind === "failure"),
            entry,
            turn,
          };
          w.wakes++;
          w.events = [];
          w.dropped = 0;
          w.more = false;
          w.missing = false;
          saveWatch(db, id, w);
        },
      });
      this.#log(id, "wake", w.wakes);
    } catch (error) {
      if (!(error instanceof MethodError) && !signal.aborted) throw error;
    }
  }
}
