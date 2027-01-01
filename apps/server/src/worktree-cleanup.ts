import { randomUUID } from "node:crypto";
import {
  errorCode,
  type ParsedParams,
  type Result,
  type SettingsValues,
} from "@whaleshark/protocol";
import {
  cleanupFailure,
  owned,
  safeMessage,
  type Candidate,
  type CleanupChecks,
  type Merge,
  type Plan,
  type Proposal,
  type Skip,
} from "./cleanup-check.ts";
import { CleanupWindow, cleanupTimeout } from "./cleanup-window.ts";
import { programsOf } from "./agent-programs.ts";
import { MethodError } from "./method-error.ts";
import type { PullRequests } from "./pull-requests.ts";
import type { SessionStore } from "./session-store.ts";
import type { Sessions } from "./sessions.ts";
import { fingerprintKeptMs, type SessionWorktrees } from "./session-worktrees.ts";
import { terminalVariable } from "./terminals/host-protocol.ts";
import type { Terminals } from "./terminals/terminals.ts";
import type { SessionClock } from "./timeline.ts";
import { cleanCaches, cacheIdentity, type CacheResult } from "./worktree-caches.ts";
import type { WorktreeSetups } from "./worktree-setups.ts";
import {
  checkTimeLimitMs,
  removeTimeLimitMs,
  type WorktreeCheck,
  type Worktrees,
} from "./worktrees.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

type Outcome = Result<"worktrees.cleanUp">["results"][number];
type Choice = { record: Candidate; item: Proposal; fingerprint: string };
type CacheChoice = {
  record: Candidate;
  fingerprint: string;
  identity: string;
  paths: string[];
  bytes: number;
  merged: boolean;
};
type Kept = { at: number; choices: Map<string, Choice>; caches: Map<string, CacheChoice> };
type Match = Awaited<ReturnType<CleanupChecks["merged"]>>;
type Decision = { skip: Skip; cache?: CacheChoice } | { choice: Choice } | { match: Match } | null;

interface Options {
  cache?: {
    dataDir: string;
    sessions: Pick<Sessions, "cleaningCaches">;
    setups: Pick<WorktreeSetups, "cleaned">;
    check: CleanupChecks["caches"];
    copies: (project: string) => readonly string[];
  };
  clock: SessionClock;
  store: Pick<
    SessionStore,
    "worktreesIn" | "worktree" | "detachedWorktree" | "session" | "worktreeUsers"
  >;
  sessions: Pick<Sessions, "read" | "pullRequest" | "addNotice">;
  archiveCommands?: { held(id: string): boolean };
  terminals: Pick<Terminals, "settleSession" | "list" | "opening" | "isSetup">;
  setups: Pick<WorktreeSetups, "running" | "attempts">;
  programsOf?: typeof programsOf;
  sessionWorktrees: Pick<SessionWorktrees, "starting" | "removeChecked">;
  worktrees: Pick<Worktrees, "check">;
  checks: Pick<CleanupChecks, "merged" | "inspect">;
  pullRequests: Pick<PullRequests, "refresh">;
  cleanPrivateFolders?: () => void;
  settings: () => Pick<SettingsValues, "worktreeIdleDays" | "worktreeSweep">;
  log: (line: string) => void;
  fail: (error: unknown) => void;
}

const unchecked: Skip = {
  reason: "not_checked",
  message: "The plan reached its check or time limit.",
};
const terminal: Skip = {
  reason: "terminal",
  message: "The session has an open or opening terminal.",
};
const lostTerminal: Skip = {
  reason: "terminal",
  message: "Close the session's lost terminal first.",
};
const uncheckedPrograms: Skip = {
  reason: "terminal",
  message:
    "Whaleshark cannot check whether programs from setup still run here. Remove this worktree from its session.",
};
const changed: Skip = { reason: "check_failed", message: "The worktree changed during the check." };

function failed(error: unknown): Skip {
  return { reason: "check_failed", message: safeMessage(cleanupFailure(error).message) };
}

function invalid() {
  return new MethodError(errorCode.invalidParams, "Make the cleanup plan again");
}

async function fourAtOnce<T>(
  rows: readonly T[],
  window: CleanupWindow,
  work: (row: T, index: number) => Promise<void>,
) {
  const entries = rows.entries();
  async function worker() {
    for (const [index, row] of entries) {
      if (window.expired) return;
      await work(row, index);
    }
  }
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(rows.length, 4) }, worker),
  );
  for (const result of workers) if (result.status === "rejected") throw result.reason;
}

function sweepable(check: WorktreeCheck) {
  return check.present && check.branch.delete && check.unpushed.count === 0 && !check.unpushed.more;
}

function notice(
  record: Candidate,
  evidence: Merge,
  result: Extract<Outcome, { outcome: "removed" }>,
) {
  const branch = result.branchDeleted
    ? "and its branch " + record.branch
    : "but kept its branch " + record.branch;
  const why =
    evidence.kind === "git"
      ? "it was merged into " + evidence.ref
      : `its pull request #${evidence.number} was merged`;
  return `The automatic cleanup removed this worktree ${branch}: ${why}${result.folderLeft ? ". The folder was left in place." : ""}`;
}

export class WorktreeCleanup {
  #options: Options;
  #plans = new Map<string, Kept>();
  #building: Promise<Plan> | undefined;
  #tail = Promise.resolve();
  #stop = new AbortController();
  #timer: unknown;
  #due = 0;
  #enabled = false;
  #started = false;
  #generation = 0;

  constructor(options: Options) {
    this.#options = options;
  }

  start() {
    if (this.#started || this.#stop.signal.aborted) return;
    this.#started = true;
    if (this.#enabled) this.#schedule(this.#generation);
    else this.settingsChanged(true);
  }

  settingsChanged(startup = false) {
    const { clock, settings } = this.#options;
    const enabled = settings().worktreeSweep === true;
    if (this.#stop.signal.aborted || this.#enabled === enabled) return;
    this.#enabled = enabled;
    this.#generation++;
    clock.clearTimeout(this.#timer);
    if (enabled) this.#due = clock.now() + (startup ? 10 : 1) * minute;
    if (this.#started && enabled) this.#schedule(this.#generation);
  }

  #active(generation: number) {
    return (
      !this.#stop.signal.aborted &&
      this.#generation === generation &&
      this.#options.settings().worktreeSweep === true
    );
  }

  #schedule(generation: number) {
    const { clock, fail } = this.#options;
    if (!this.#active(generation)) return;
    this.#timer = clock.setTimeout(
      () => {
        if (!this.#active(generation)) return;
        if (clock.now() < this.#due) return this.#schedule(generation);
        const run = this.#tail.then(async () => {
          if (!this.#active(generation)) return;
          const window = new CleanupWindow(clock, 30 * minute, this.#stop.signal);
          try {
            this.#options.cleanPrivateFolders?.();
            await this.#sweep(window, generation);
          } finally {
            window.close();
          }
        });
        this.#tail = run.catch(fail).then(() => {
          if (!this.#active(generation)) return;
          this.#due = clock.now() + day;
          this.#schedule(generation);
        });
      },
      Math.max(0, Math.min(minute, this.#due - clock.now())),
    );
  }

  async close() {
    this.#options.clock.clearTimeout(this.#timer);
    this.#stop.abort(cleanupTimeout());
    this.#plans.clear();
    await this.#tail;
  }

  #exclusive<T>(
    ms: number,
    work: (window: CleanupWindow) => Promise<T>,
    late: () => T,
  ): Promise<T> {
    const window = new CleanupWindow(this.#options.clock, ms, this.#stop.signal);
    const before = this.#tail;
    const run = async () => {
      try {
        try {
          await window.read(before);
        } catch {
          return late();
        }
        return await work(window);
      } finally {
        window.close();
      }
    };
    const result = run();
    this.#tail = Promise.allSettled([before, result]).then(() => {});
    return result;
  }

  plan(): Promise<Plan> {
    this.#building ??= this.#exclusive(
      300_000,
      (window) => this.#build(window),
      () => {
        throw cleanupTimeout();
      },
    ).finally(() => {
      this.#building = undefined;
    });
    return this.#building;
  }

  #records(sweep: boolean) {
    const { store, sessions } = this.#options;
    const rows: Candidate[] = [];
    for (const row of store.worktreesIn(sweep ? ["ready"] : ["ready", "missing"])) {
      const { session } = row;
      if (!session) {
        rows.push({
          ...row,
          session: row.id,
          detached: true,
          lastUsed: Math.max(row.created, row.lastTurnEnd ?? 0),
        });
        continue;
      }
      if (store.session(session)?.worktree?.id !== row.id) continue;
      const data = sessions.read({ sessions: [session] }).sessions[0]?.data;
      if (data && data.project === row.project)
        rows.push({
          ...row,
          session,
          lastUsed: Math.max(data.lastActivity, row.created, row.lastTurnEnd ?? 0),
        });
    }
    return rows.sort((a, b) => a.lastUsed - b.lastUsed);
  }

  #excluded(record: Candidate): Skip | undefined {
    const { sessions, store, sessionWorktrees, clock } = this.#options;
    const { session } = record;
    const data = record.detached
      ? undefined
      : sessions.read({ sessions: [session] }).sessions[0]?.data;
    if (!record.detached && data?.worktree?.state !== record.state) return changed;
    for (const id of store.worktreeUsers(session)) {
      const state =
        id === session ? data?.state : sessions.read({ sessions: [id] }).sessions[0]?.data.state;
      if (state === "working" || state === "needs-you")
        return { reason: "working", message: "The session is working or needs you." };
    }
    if (sessionWorktrees.starting(record.id))
      return { reason: "starting", message: "The session is starting." };
    const row = record.detached ? store.detachedWorktree(record.id) : store.worktree(record.id);
    if (
      !row ||
      row.session !== (record.detached ? null : session) ||
      row.project !== record.project ||
      (!record.detached && store.session(session)?.worktree?.id !== record.id) ||
      row.state !== record.state ||
      row.folder !== record.folder ||
      row.branch !== record.branch ||
      row.repository !== record.repository
    )
      return changed;
    const used = Math.max(row.lastTurnEnd ?? 0, row.created, data?.lastActivity ?? 0);
    if (clock.now() - used < hour)
      return { reason: "recent", message: "The session was used in the last hour." };
    if (used !== record.lastUsed) return changed;
  }

  #held(record: Candidate): Skip | undefined {
    if (this.#options.archiveCommands?.held(record.id))
      return {
        reason: "terminal",
        message: "The worktree’s archive command is waiting or running.",
      };
    const { terminals, setups, store } = this.#options;
    const attempts = setups.attempts(record.id);
    const lastSuccess = attempts.findLastIndex(({ state }) => state === "succeeded");
    let lost = false;
    for (const id of store.worktreeUsers(record.session)) {
      if (terminals.opening(id) || setups.running(id)) return terminal;
      for (const { id: open, state } of terminals.list({ session: id })) {
        if (state === "lost")
          lost ||= !attempts.slice(0, Math.max(0, lastSuccess)).some((a) => a.terminal === open);
        else if (state === "running" || !terminals.isSetup(open)) return terminal;
      }
    }
    return this.#setupProgram(attempts) ?? (lost ? lostTerminal : undefined);
  }

  #setupProgram(attempts: ReturnType<WorktreeSetups["attempts"]>): Skip | undefined {
    const marks = new Set(attempts.flatMap(({ terminal }) => terminal ?? []));
    if (marks.size === 0) return;
    let program;
    try {
      [program] = (this.#options.programsOf ?? programsOf)(marks, terminalVariable);
    } catch {
      return uncheckedPrograms;
    }
    return (
      program && {
        reason: "terminal",
        message: `A program that setup started still runs, process ${program.pid}. Stop it, then clean up again.`,
      }
    );
  }

  async #settleTerminals(session: string, window: CleanupWindow) {
    const { terminals, store } = this.#options;
    for (const id of store.worktreeUsers(session)) await window.read(terminals.settleSession(id));
  }

  async #eligible(record: Candidate, window: CleanupWindow) {
    const skip = this.#excluded(record);
    if (skip) return skip;
    await this.#settleTerminals(record.session, window);
    return this.#excluded(record) ?? this.#held(record);
  }

  async #refresh(record: Candidate, window: CleanupWindow, plan: Plan) {
    const { sessions, pullRequests } = this.#options;
    const { session } = record;
    if (record.detached) return;
    if (sessions.pullRequest(session) && plan.forge === "none") plan.forge = "ok";
    if (record.state === "missing" || !(await window.read(owned(record)))) return;
    try {
      const reading = await window.read(pullRequests.refresh({ session }));
      if (plan.forge === "none" && (reading.pullRequest || (reading.repository && reading.branch)))
        plan.forge = "ok";
    } catch (error) {
      const problem = cleanupFailure(error);
      if (window.expired) throw problem;
      if (problem.code === errorCode.gitUnavailable) throw problem;
      if (
        problem.code === errorCode.worktreeMissing ||
        problem.code === errorCode.notFound ||
        problem.code === errorCode.notOnForge ||
        problem.code === errorCode.noRemote
      )
        return;
      plan.forge = "unreachable";
      plan.forgeMessage ??= safeMessage(problem.message, 500);
    }
  }

  #idle(record: Candidate, days: number) {
    return this.#options.clock.now() - record.lastUsed > days * day;
  }

  async #check(
    record: Candidate,
    match: Match,
    outer: CleanupWindow,
    sweep: boolean,
  ): Promise<Decision> {
    const { clock, checks, worktrees } = this.#options;
    const { session, folder, branch } = record;
    const skip = this.#excluded(record) ?? this.#held(record);
    if (skip) return { skip };
    const window = new CleanupWindow(clock, checkTimeLimitMs, outer.signal, outer.end);
    let check: WorktreeCheck;
    try {
      check = await window.read(worktrees.check(record.project, record, window));
    } finally {
      window.close();
    }
    if (sweep && !sweepable(check)) return null;
    const blocked = await outer.read(checks.inspect(record, check, outer));
    if (blocked) {
      if (!sweep && blocked.reason === "changes" && (!match || check.branch.tip === match.tip)) {
        const caches = await this.#caches(record, check, outer);
        if (caches)
          return {
            skip: blocked,
            cache: {
              record,
              identity: cacheIdentity(caches),
              paths: caches.directories.map((dir) => dir.path),
              bytes: caches.bytes,
              fingerprint: check.fingerprint,
              merged: !!match,
            },
          };
      }
      return { skip: blocked };
    }
    if (match && check.branch.tip !== match.tip) return { skip: changed };
    const late = this.#excluded(record) ?? this.#held(record);
    if (late) return { skip: late };
    const branchKept =
      check.branch.tip !== null && (check.unpushed.count > 0 || check.unpushed.more);
    const item: Proposal = {
      session,
      folder,
      branch,
      present: check.present,
      branchKept,
      ...(branchKept && { unpushed: check.unpushed }),
      ...(match
        ? { why: "merged", evidence: match.evidence }
        : { why: "idle", evidence: { lastUsed: record.lastUsed } }),
    };
    return { choice: { record, item, fingerprint: check.fingerprint } };
  }

  async #caches(record: Candidate, check: WorktreeCheck, window: CleanupWindow) {
    const { cache, checks, store } = this.#options;
    if (
      !cache ||
      !check.present ||
      record.detached ||
      record.state !== "ready" ||
      [...store.worktreeUsers(record.session)].some(
        (id) => id !== record.session && store.session(id)?.worktree?.id === record.id,
      )
    )
      return;
    if (await checks.inspect(record, check, window, true)) return;
    const caches = await cache.check(record, window, cache.copies(record.project));
    if (!this.#excluded(record) && !this.#held(record)) return caches;
  }

  async #build(window: CleanupWindow) {
    const { clock, settings, checks } = this.#options;
    const idleDays = settings().worktreeIdleDays ?? 14;
    const plan: Plan = {
      plan: randomUUID(),
      proposed: [],
      skipped: [],
      skippedCount: 0,
      forge: "none",
      idleDays,
    };
    const records = this.#records(false);
    const decisions = new Map<Candidate, Decision>();
    await fourAtOnce(records, window, async (record) => {
      try {
        const skip = await this.#eligible(record, window);
        if (skip) {
          decisions.set(record, { skip });
          return;
        }
        await this.#refresh(record, window, plan);
        const match = await window.read(checks.merged(record, window));
        decisions.set(record, match || this.#idle(record, idleDays) ? { match } : null);
      } catch (error) {
        const skip = failed(error);
        if (!window.expired) decisions.set(record, { skip });
      }
    });
    const candidates = records.filter((record) => {
      const result = decisions.get(record);
      return result && "match" in result;
    });
    await fourAtOnce(candidates.slice(0, 100), window, async (record) => {
      const decision = decisions.get(record);
      if (!decision || !("match" in decision)) return;
      try {
        const result = await this.#check(record, decision.match, window, false);
        if (!window.expired) decisions.set(record, result);
      } catch (error) {
        const skip = failed(error);
        if (!window.expired) decisions.set(record, { skip });
      }
    });
    if (this.#stop.signal.aborted) throw cleanupTimeout();
    const choices = new Map<string, Choice>();
    const caches = new Map<string, CacheChoice>();
    for (const record of records) {
      const result = decisions.get(record);
      if (result === null) continue;
      if (result && "choice" in result) {
        plan.proposed.push(result.choice.item);
        choices.set(record.session, result.choice);
      } else {
        plan.skippedCount++;
        if (plan.skipped.length < 500) {
          const choice = result && "skip" in result ? result.cache : undefined;
          if (choice) caches.set(record.session, choice);
          plan.skipped.push({
            ...(choice && {
              caches: {
                paths: choice.paths,
                bytes: choice.bytes,
              },
            }),
            session: record.session,
            branch: record.branch,
            ...(result && "skip" in result ? result.skip : unchecked),
          });
        }
      }
    }
    this.#plans.set(plan.plan, { at: clock.now(), choices, caches });
    for (const [id, kept] of this.#plans) {
      if (this.#plans.size <= 4 && clock.now() - kept.at <= fingerprintKeptMs) break;
      this.#plans.delete(id);
    }
    return plan;
  }

  async cleanCaches({
    plan,
    sessions,
  }: ParsedParams<"worktrees.cleanCaches">): Promise<Result<"worktrees.cleanCaches">> {
    const kept = this.#plans.get(plan);
    const { cache, clock } = this.#options;
    if (
      !cache ||
      !kept ||
      !sessions.length ||
      sessions.length > 100 ||
      new Set(sessions).size !== sessions.length ||
      clock.now() - kept.at > fingerprintKeptMs
    )
      throw invalid();
    const choices = sessions.map((session) => {
      const choice = kept.caches.get(session);
      if (!choice) throw invalid();
      return choice;
    });
    this.#plans.delete(plan);
    const results: CacheResult[] = sessions.map((session) => ({ session, outcome: "not_started" }));
    return this.#exclusive(
      570_000,
      async (window) => {
        if (clock.now() - kept.at > fingerprintKeptMs) throw invalid();
        await fourAtOnce(choices, window, async (choice, index) => {
          const { record, identity, merged, fingerprint } = choice;
          const { session } = record;
          const ready = () => {
            window.check();
            const skip = this.#excluded(record) ?? this.#held(record);
            if (skip && skip.reason !== "check_failed")
              throw new MethodError(errorCode.sessionBusy, skip.message);
            return (
              !skip &&
              (merged || this.#idle(record, this.#options.settings().worktreeIdleDays ?? 14))
            );
          };
          const recheck = async () => {
            if (!ready()) return false;
            const check = await this.#options.worktrees.check(record.project, record, window);
            if (check.fingerprint !== fingerprint) return false;
            if (
              merged &&
              (await this.#options.checks.merged(record, window))?.tip !== check.branch.tip
            )
              return false;
            const current = await this.#caches(record, check, window);
            return current && cacheIdentity(current) === identity && ready() ? current : undefined;
          };
          try {
            results[index] = await cache.sessions.cleaningCaches<CacheResult>(session, async () => {
              await this.#settleTerminals(session, window);
              const caches = await recheck();
              if (!caches) return { session, outcome: "changed" };
              return cleanCaches(
                record,
                caches,
                cache.dataDir,
                window,
                async () => !!(await recheck()),
                ready,
                (id, text) => cache.setups.cleaned(session, record.id, id, text),
              );
            });
          } catch (error) {
            results[index] = {
              session,
              outcome: "refused",
              message:
                error instanceof MethodError
                  ? safeMessage(error.message, 500)
                  : "Could not safely copy or clean the caches.",
            };
          }
        });
        return { results };
      },
      () => ({ results }),
    );
  }

  async cleanUp({
    plan,
    remove,
    deleteBranches,
  }: ParsedParams<"worktrees.cleanUp">): Promise<Result<"worktrees.cleanUp">> {
    const kept = this.#plans.get(plan);
    const { clock } = this.#options;
    if (
      !kept ||
      clock.now() - kept.at > fingerprintKeptMs ||
      new Set(remove).size !== remove.length ||
      new Set(deleteBranches).size !== deleteBranches.length ||
      deleteBranches.some((id) => !remove.includes(id) || !kept.choices.get(id)?.item.branchKept)
    )
      throw invalid();
    const choices = remove.map((id) => {
      const choice = kept.choices.get(id);
      if (!choice) throw invalid();
      return choice;
    });
    this.#plans.delete(plan);
    const results: Outcome[] = remove.map((session) => ({ session, outcome: "not_started" }));
    return this.#exclusive(
      570_000,
      async (window) => {
        if (clock.now() - kept.at > fingerprintKeptMs) throw invalid();
        await fourAtOnce(choices, window, async (choice, index) => {
          results[index] = await this.#remove(
            choice,
            deleteBranches.includes(choice.record.session),
            window,
          );
        });
        return { results };
      },
      () => ({ results }),
    );
  }

  async #remove(
    choice: Choice,
    deleteUnpushed: boolean,
    outer: CleanupWindow,
    generation?: number,
  ): Promise<Outcome> {
    const { record, item, fingerprint } = choice;
    const { session } = record;
    const { clock, settings, checks, sessionWorktrees } = this.#options;
    const window =
      generation === undefined
        ? new CleanupWindow(clock, removeTimeLimitMs, outer.signal, outer.end)
        : new CleanupWindow(clock, removeTimeLimitMs, this.#stop.signal);
    let enteredRemover = false;
    const ready = () => {
      window.check();
      const skip = this.#excluded(record) ?? this.#held(record);
      if (skip?.reason === "check_failed") return false;
      if (skip) throw new MethodError(errorCode.sessionBusy, skip.message);
      if (generation !== undefined && !this.#active(generation)) return false;
      return item.why !== "idle" || this.#idle(record, settings().worktreeIdleDays ?? 14);
    };
    try {
      if (!ready()) return { session, outcome: "changed" };
      await this.#settleTerminals(session, window);
      if (!ready()) return { session, outcome: "changed" };
      const result = await sessionWorktrees.removeChecked(session, record.id, {
        fingerprint,
        deleteUnpushed,
        cleanup: {
          window,
          started: () => {
            enteredRemover = true;
          },
          ready,
          confirm: async (check) => {
            if (!ready() || (generation !== undefined && !sweepable(check))) return false;
            if (await window.read(checks.inspect(record, check, window))) return false;
            if (item.why === "merged") {
              const match = await window.read(checks.merged(record, window));
              if (!match || match.tip !== check.branch.tip) return false;
              if (generation !== undefined) item.evidence = match.evidence;
            }
            return ready();
          },
        },
      });
      if (!result.removed) return { session, outcome: "changed" };
      return {
        session,
        outcome: "removed",
        branchDeleted: result.branchDeleted,
        folderLeft: result.folderLeft,
      };
    } catch (error) {
      const problem = cleanupFailure(error);
      if (generation !== undefined && !enteredRemover)
        this.#options.log("Automatic worktree removal failed with " + problem.code);
      return {
        session,
        outcome: "refused",
        code: problem.code,
        message: safeMessage(problem.message, 500),
      };
    } finally {
      window.close();
    }
  }

  async #sweep(window: CleanupWindow, generation: number) {
    const { sessions, checks, log } = this.#options;
    let removed = 0,
      changes = 0,
      failures = 0;
    for (const record of this.#records(true)) {
      if (removed >= 50 || window.expired || !this.#active(generation)) break;
      try {
        if ((await this.#eligible(record, window)) || !this.#active(generation)) continue;
        const match = await window.read(checks.merged(record, window));
        if (!match || !this.#active(generation)) continue;
        const decision = await this.#check(record, match, window, true);
        if (!decision || !("choice" in decision) || window.expired || !this.#active(generation))
          continue;
        const { choice } = decision;
        const outcome = await this.#remove(choice, false, window, generation);
        if (outcome.outcome === "removed" && choice.item.why === "merged") {
          removed++;
          if (!record.detached)
            sessions.addNotice(
              record.session,
              notice(record, choice.item.evidence, outcome),
              "cleanup",
            );
        } else if (outcome.outcome === "changed") changes++;
        else if (outcome.outcome === "refused") failures++;
      } catch (error) {
        const failure = cleanupFailure(error);
        failures++;
        log("Automatic worktree check failed with " + failure.code);
      }
    }
    log(`Automatic worktree cleanup removed ${removed}, changed ${changes}, failed ${failures}`);
  }
}
