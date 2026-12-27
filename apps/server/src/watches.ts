import type { DatabaseSync } from "node:sqlite";
import { errorCode, type ParsedParams, type Result } from "@whaleshark/protocol";
import { repositoryKey } from "./repository-key.ts";
import type { Sessions } from "./sessions.ts";
import { isOpen, repositoryId } from "./link-state.ts";
import { pullKey, type StoredPullRequest } from "./link-store.ts";
import type { SessionClock } from "./timeline.ts";
import type { Forges } from "./forge.ts";
import type { ForgeLogs } from "./forge-log.ts";
import { RateLimit } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";
import { quote } from "./log.ts";
import type { PullRequests } from "./pull-requests.ts";
import {
  activeWatches,
  sessionWatches,
  getWatch,
  saveWatch,
  full,
  outstanding,
  eligible,
  observe,
  type Watch,
} from "./watch-state.ts";
import { message } from "./watch-message.ts";

type Params = ParsedParams<"pullRequests.watch">;
interface Options {
  db: DatabaseSync;
  sessions: Sessions;
  removedPart: (session: string) => boolean;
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
const pauseWords = {
  "rate-limited": "GitHub's rate limit is used up",
  "signed-out": "GitHub is not signed in",
  unavailable: "GitHub could not be read",
};
export function pauseNotice(number: number, { reason, until }: NonNullable<Watch["pause"]>) {
  const time = new Date(until).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `Paused watching #${number}: ${pauseWords[reason]}. Next try at ${time}.`;
}
type Linked = StoredPullRequest & { session: string };
function repository(link: StoredPullRequest) {
  const { owner, name } = link.repository;
  return { forge: "github" as const, owner, name };
}
export class Watches {
  #o: Options;
  #timer?: unknown;
  #due = new Map<number, number>();
  #busy = new Map<number, AbortController>();
  #waiting = new Set<AbortController>();
  #version = new Map<number, number>();
  #closed = false;
  constructor(options: Options) {
    this.#o = options;
    const { sessions, db, pullRequests } = options;
    pullRequests.watchOf = (link) => full(getWatch(db, link));
    pullRequests.onRefresh = (session) => {
      for (const { link } of sessionWatches(db, session)) this.#cancelRead(link);
    };
    sessions.onPullsSaved = (session, links, ended) => {
      for (const link of links) this.#cancelRead(link);
      for (const link of ended) {
        const pull = sessions.links.pullById(link);
        const watch = getWatch(db, link);
        if (pull && watch) sessions.addNotice(session, this.#notice(pull, watch));
        this.#log(session, "stopped");
        this.#forget(link);
      }
      this.#arm();
    };
    sessions.onPullRemoved = (link) => {
      this.#forget(link);
      this.#version.delete(link);
      this.#arm();
    };
    sessions.onArchived = (session) => {
      const links = sessions.links
        .pulls(session)
        .filter(({ id }) => this.#due.has(id) || this.#busy.has(id));
      for (const { id } of links) this.#forget(id);
      if (links.length) this.#log(session, "archived");
      this.#arm();
    };
  }
  #forget(link: number) {
    this.#cancel(link);
    this.#bump(link);
    this.#due.delete(link);
  }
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
  #bump(link: number) {
    this.#version.set(link, (this.#version.get(link) ?? 0) + 1);
  }
  #cancelRead(link: number) {
    const busy = this.#busy.get(link);
    if (busy && !this.#waiting.has(busy)) this.#cancel(link);
  }
  #cancel(link: number) {
    this.#busy.get(link)?.abort(conflict());
  }
  load() {
    const { db, clock, sessions } = this.#o;
    const queued = db.prepare("SELECT 1 FROM queue_entries WHERE session_id = ? AND id = ?");
    for (const { link: id, session, watch } of activeWatches(db)) {
      if (watch.pause?.reason === "rate-limited") {
        const link = sessions.links.pullById(id);
        if (link)
          this.#o.forges
            .provider(link.forge)
            .restoreRateLimit(watch.pause.until - watch.offset * 1000);
      }
      if (this.#o.removedPart(session)) {
        saveWatch(db, id);
        sessions.publishLinks(session);
        continue;
      }
      const { last } = watch;
      if (last && (last.turn !== undefined || (last.entry && !queued.get(session, last.entry)))) {
        last.turn = undefined;
        last.entry = undefined;
        saveWatch(db, id, watch);
      }
      this.#due.set(id, watch.pause?.until ?? nextCheck(clock.now(), watch.offset));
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
  target(session: string, number?: number) {
    const { links } = this.#o.sessions;
    const pulls = links.pulls(session);
    if (!pulls.length)
      throw new MethodError(
        errorCode.notFound,
        "This session has no linked pull request. Link one with pull_request_link first.",
      );
    const open = pulls.filter((link) => isOpen(link.pullRequest));
    const main = links.main(session)!;
    const matches =
      number === undefined
        ? open.length
          ? open
          : [main]
        : pulls.filter((link) => link.pullRequest.number === number);
    const link =
      matches.length > 1 && number !== undefined
        ? matches.find(
            (link) =>
              repositoryId(link.forge, link.repository) ===
              repositoryId(main.forge, main.repository),
          )
        : matches.length === 1
          ? matches[0]
          : undefined;
    if (!link)
      throw matches.length
        ? new MethodError(
            errorCode.invalidParams,
            `This session has several open pull requests: ${matches.map((link) => "#" + link.pullRequest.number).join(", ")}. Give the number of one.`,
          )
        : new MethodError(errorCode.notFound, `Pull request #${number} is not linked here.`);
    return {
      repository: repository(link),
      number: link.pullRequest.number,
      title: link.pullRequest.title,
      version: this.#versionOf(link),
    };
  }
  #versionOf({ id }: StoredPullRequest) {
    return `${id}:${this.#version.get(id) ?? 0}`;
  }
  #linked({ session, repository, number }: Params) {
    const pulls = this.#o.sessions.links.pulls(session);
    if (!pulls.length) this.target(session);
    const link = pulls.find(
      ({ forge, repository: { owner, name }, pullRequest }) =>
        forge === repository.forge &&
        owner.toLowerCase() === repository.owner.toLowerCase() &&
        name.toLowerCase() === repository.name.toLowerCase() &&
        pullRequest.number === number,
    );
    if (this.#closed || !link) throw conflict();
    return link;
  }
  async change(params: Params, approval?: string, version?: string) {
    const { session, on, number } = params;
    const { sessions, db, clock } = this.#o;
    const link = this.#linked(params);
    const { id } = link;
    if (version !== undefined && version !== this.#versionOf(link)) throw conflict();
    const prior = getWatch(db, id);
    if (!on) {
      this.#forget(id);
      saveWatch(db, id);
      sessions.publishLinks(session);
      if (approval && prior && !prior.stopped)
        sessions.addNotice(session, "Stopped watching #" + number + " at the agent's request.");
      if (prior) this.#log(session, "off");
      this.#arm();
      return { watch: null };
    }
    if (sessions.isArchived(session))
      throw new MethodError(errorCode.sessionArchived, "The session is archived.");
    if (this.#o.removedPart(session))
      throw new MethodError(errorCode.notAllowed, "This part was removed from the plan");
    if (!isOpen(link.pullRequest)) throw closed();
    const active = activeWatches(db);
    const previous = prior && !prior.stopped ? prior : undefined;
    if (!previous && active.length >= 20)
      throw new MethodError(
        errorCode.limitReached,
        "At most 20 pull requests can be watched at once on this connection.",
      );
    const w: Watch = previous ?? {
      offset: offset(session, new Set(active.map((a) => a.watch.offset))),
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
    if (w.cursor) w.since = clock.now();
    w.approval = approval;
    w.wakes = 0;
    this.#forget(id);
    saveWatch(db, id, w);
    sessions.publishLinks(session);
    await this.#check(id);
    const result = getWatch(db, id);
    if (result?.stopped === "closed" || result?.stopped === "merged") throw closed();
    return { watch: full(result) };
  }
  async #check(id: number) {
    const { db, sessions, clock, forges, pullRequests, fail } = this.#o;
    const old = getWatch(db, id);
    const link = sessions.links.pullById(id);
    if (!old || old.stopped || !link || this.#closed) return;
    const { session } = link;
    const controller = new AbortController();
    this.#busy.set(id, controller);
    const { signal } = controller;
    const forge = forges.provider(link.forge);
    const request = forges.request();
    request.signal = AbortSignal.any([signal, request.signal]);
    request.scrub = (value) => sessions.scrubCheck(session, value);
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
        await pullRequests.beforeWatch(link, signal);
      } finally {
        this.#waiting.delete(controller);
      }
      if (signal.aborted) return;
      const current = sessions.links.pullById(id);
      if (!current) return;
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
      if (!baseline.account) saveWatch(db, id, { ...baseline, account: login });
      unsubscribe = forge.cache.onInvalidate((repo, reason) => {
        if (!repo) controller.abort(reason ?? conflict());
      });
      const cursor =
        baseline.account && baseline.account !== login
          ? null
          : (baseline.cursor ?? { at: Math.floor(baseline.since / 1000) * 1000, ids: [] });
      const read = await forge.watchState(
        link.repository,
        link.pullRequest.number,
        cursor,
        request,
      );
      if (signal.aborted || forge.cache.login !== login) return;
      const w = getWatch(db, id)!;
      if (w.account && w.account !== login) {
        const pending = new Set(w.events.filter((e) => e.kind === "failure").map((e) => e.id));
        w.failed = w.failed.filter((id) => !pending.has(id));
        w.events = [];
      }
      w.cursor = cursor;
      w.account = login;
      const added = observe(w, read, !outstanding(old));
      if (added === "overflow") {
        w.overflow = true;
        saveWatch(db, id, w);
        throw new MethodError(errorCode.forgeFailed, "Too many failed checks.");
      }
      w.pause = undefined;
      w.retries = 0;
      sessions.saveWatched(
        session,
        {
          ...current,
          details: read.details,
          pullRequest: {
            ...read.pull,
            linkedBy: current.pullRequest.linkedBy,
            checkedAt: clock.now(),
          },
        },
        id,
        w,
      );
      pullRequests.watchRead(link);
      if (w.stopped) {
        this.#bump(id);
        sessions.addNotice(session, this.#notice(link, w));
        this.#log(session, w.stopped);
        return;
      }
      if (added) this.#log(session, "events", added);
      if (!eligible(w, clock.now()) || !sessions.watchReady(session)) return;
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
      sessions.publishLinks(session);
      if (notify) {
        const { reason } = w.pause!;
        sessions.addNotice(session, pauseNotice(link.pullRequest.number, w.pause!));
        this.#log(session, reason);
      }
    } finally {
      if (!delivering) finish();
    }
  }
  async #deliver(id: number, link: Linked, w: Watch, signal: AbortSignal) {
    const { sessions, db, clock, logs, forges } = this.#o;
    const { session } = link;
    const { number } = link.pullRequest;
    const pages = new Map<string, Result<"forge.log">>();
    const check = () => {
      if (signal.aborted || this.#closed) throw conflict();
      const current = getWatch(db, id);
      if (
        !current ||
        !eligible(current, clock.now()) ||
        current.wakes !== w.wakes ||
        !sessions.watchReady(session) ||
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
              target: { session },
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
      const text = message(w, pullKey(link), pages, (value, options) =>
        sessions.scrubCheck(session, value, false, options),
      );
      await sessions.reportWatch(session, text, {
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
      this.#log(session, "wake", w.wakes);
    } catch (error) {
      if (!(error instanceof MethodError) && !signal.aborted) throw error;
    }
  }
}
