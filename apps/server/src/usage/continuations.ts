import type { DatabaseSync } from "node:sqlite";
import type { SessionClock } from "../timeline.ts";
import type { Limits, Session, SettingsValues } from "@whaleshark/protocol";
import type { SessionRecord } from "../session-store.ts";

export const continueText =
  "Continue where you stopped. The usage limit that stopped your last turn has reset.";
const minute = 60_000;

function codexAllowance(id: string) {
  return id.replace(/^(primary|secondary)/u, "");
}

export function resolveReset(
  agent: string,
  reported: number | null,
  now: number,
  reading?: Limits | null,
) {
  function usable(time: number | null): time is number {
    return (
      time !== null && Number.isSafeInteger(time) && time > now && time - now <= 8 * 86_400_000
    );
  }
  if (usable(reported)) return reported;
  let best: { id: string; percentUsed: number; resetsAt: number } | undefined;
  for (const { id, percentUsed, resetsAt } of reading?.windows ?? []) {
    if (percentUsed === null || percentUsed <= 95 || !usable(resetsAt)) continue;
    if (
      !best ||
      percentUsed > best.percentUsed ||
      (agent === "codex" &&
        percentUsed === 100 &&
        resetsAt > best.resetsAt &&
        codexAllowance(id) === codexAllowance(best.id))
    ) {
      best = { id, percentUsed, resetsAt };
    }
  }
  return best?.resetsAt ?? null;
}

export function continueTime(resetsAt: number) {
  return resetsAt + minute;
}

export function limitWait(record: SessionRecord): Session["data"]["limitWait"] {
  if (!record.limit) return null;
  const { resetsAt } = record.limit;
  const action =
    resetsAt !== null && record.continueAt === continueTime(resetsAt)
      ? "continue"
      : resetsAt !== null && resetsAt === record.snoozedUntil
        ? "snooze"
        : "none";
  return { resetsAt, action };
}

export type LimitSettings = Pick<SettingsValues, "continueAfterLimit" | "snoozeUntilLimit">;

export function planContinue(record: SessionRecord, settings: LimitSettings) {
  const reset = record.limit?.resetsAt;
  if (reset === null) return "Whaleshark does not know when the usage limit will reset.";
  if (record.parent != null || reset === undefined || !settings.continueAfterLimit) return;
  if (record.continueCount >= 3)
    return "Whaleshark has continued this session three times in a row. Send a message to continue again.";
  record.continueAt = continueTime(reset);
}

export function dropReason(record: SessionRecord, now: number) {
  if (record.parent != null) return "the session is a subagent";
  if (record.archivedAt !== null) return "the session was archived";
  if (record.state === "working" || record.state === "needs-you") return "a turn was running";
  if (
    record.state !== "error" ||
    record.continueAt === null ||
    record.limit?.resetsAt !== record.continueAt - minute
  )
    return "another turn has ended since the limit was reached";
  if (now - record.continueAt > 12 * 60 * minute) return "the reset was more than 12 hours ago";
  if (record.worktree && record.worktree.state !== "ready") return "its worktree is gone";
  return undefined;
}

export class ContinueTimer {
  schedules?: { earliest(): number | undefined; wake(): void };
  #db: DatabaseSync;
  #clock: SessionClock;
  #start: (id: string, at: number) => void | Promise<void>;
  #fail: (error: unknown) => void;
  #timer: unknown;
  #busy = new Set<string>();
  #closed = false;

  constructor(
    db: DatabaseSync,
    clock: SessionClock,
    start: (id: string, at: number) => void | Promise<void>,
    fail: (error: unknown) => void,
  ) {
    this.#db = db;
    this.#clock = clock;
    this.#start = start;
    this.#fail = fail;
  }

  close() {
    this.#closed = true;
    this.#clock.clearTimeout(this.#timer);
  }

  schedule() {
    if (this.#closed) return;
    this.#clock.clearTimeout(this.#timer);
    const rows = this.#db
      .prepare(
        "SELECT id, continue_at FROM sessions WHERE continue_at IS NOT NULL ORDER BY continue_at",
      )
      .iterate();
    let next = this.schedules?.earliest();
    for (const row of rows) {
      if (this.#busy.has(String(row.id))) continue;
      next = Math.min(next ?? Infinity, Number(row.continue_at));
      break;
    }
    if (next !== undefined) {
      const delay = Math.max(0, Math.min(next - this.#clock.now(), minute));
      this.#timer = this.#clock.setTimeout(() => this.#wake(), delay);
    }
  }

  #wake() {
    if (this.#closed) return;
    try {
      this.schedules?.wake();
      const due = this.#db
        .prepare("SELECT id, continue_at FROM sessions WHERE continue_at <= ? ORDER BY continue_at")
        .all(this.#clock.now());
      for (const row of due) {
        const id = String(row.id);
        if (this.#busy.has(id)) continue;
        const work = this.#start(id, Number(row.continue_at));
        if (work) {
          this.#busy.add(id);
          work
            .then(() => {
              this.#busy.delete(id);
              this.schedule();
            })
            .catch((error: unknown) => {
              if (!this.#closed) this.#fail(error);
            });
        }
      }
      this.schedule();
    } catch (error) {
      this.#fail(error);
    }
  }
}
