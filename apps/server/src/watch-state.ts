import type { DatabaseSync } from "node:sqlite";
import type { PullRequestWatch } from "@whaleshark/protocol";
import type { Check, PullDetails, PullRequest } from "./forge.ts";

export interface Cursor {
  at: number;
  ids: string[];
  overflow?: boolean;
}
export interface Comment {
  kind: "comment" | "review" | "line";
  id: string;
  at: number;
  author: string | null;
  body?: string;
  cut?: boolean;
  path?: string;
  line?: number;
  verdict?: string;
}
export type Failure = Pick<Check, "name" | "run" | "job"> & {
  kind: "failure";
  at: number;
  id: string;
};
export interface Reading {
  pull: PullRequest;
  details?: PullDetails;
  checks: (Check & { id: string; at: number })[];
  comments: Comment[];
  more: boolean;
  missing: boolean;
  incompleteChecks?: boolean;
}
export interface Watch {
  since: number;
  approval?: string;
  offset: number;
  wakes: number;
  head?: string;
  failed: string[];
  cursor: Cursor | null;
  events: (Failure | Comment)[];
  dropped: number;
  more: boolean;
  missing: boolean;
  pause?: { reason: "rate-limited" | "signed-out" | "unavailable"; until: number };
  stopped?: string;
  retries: number;
  overflow?: boolean;
  last?: { at: number; head: string; failure: boolean; entry?: string; turn?: number };
  account?: string;
}

export function summary(w: Watch) {
  return {
    state: w.stopped ? "stopped" : w.pause ? "paused" : "on",
    wakes: w.wakes,
    ...(w.stopped ? { reason: w.stopped } : w.pause),
  };
}
export function full(w?: Watch): PullRequestWatch | null {
  return w
    ? {
        ...summary(w),
        on: !w.stopped,
        by: w.approval ? "agent" : "person",
        since: w.since,
        lastWakeAt: w.last?.at ?? null,
        pending: w.events.length,
      }
    : null;
}
export function getWatch(db: DatabaseSync, link: number): Watch | undefined {
  const row = db.prepare("SELECT data FROM pull_request_watches WHERE link=?").get(link);
  return row ? (JSON.parse(String(row.data)) as Watch) : undefined;
}
export function saveWatch(db: DatabaseSync, link: number, w?: Watch) {
  if (!w) db.prepare("DELETE FROM pull_request_watches WHERE link=?").run(link);
  else
    db.prepare("INSERT OR REPLACE INTO pull_request_watches(link,data,summary) VALUES(?,?,?)").run(
      link,
      JSON.stringify(w),
      JSON.stringify(summary(w)),
    );
}
const watchesOf =
  "SELECT w.link, l.session_id AS session, w.data FROM pull_request_watches w JOIN session_pull_requests l ON l.id = w.link WHERE json_extract(w.summary,'$.state') <> 'stopped'";
function storedWatches(rows: Record<string, unknown>[]) {
  return rows.map((row) => ({
    link: Number(row.link),
    session: String(row.session),
    watch: JSON.parse(String(row.data)) as Watch,
  }));
}
export function activeWatches(db: DatabaseSync) {
  return storedWatches(db.prepare(watchesOf).all());
}
export function sessionWatches(db: DatabaseSync, session: string) {
  return storedWatches(db.prepare(watchesOf + " AND l.session_id = ?").all(session));
}
export function clearWatches(db: DatabaseSync, session: string) {
  db.prepare(
    "DELETE FROM pull_request_watches WHERE link IN (SELECT id FROM session_pull_requests WHERE session_id = ?)",
  ).run(session);
}
export function outstanding(w: Watch) {
  return w.last?.turn !== undefined || w.last?.entry !== undefined;
}
export function eligible(w: Watch, now: number) {
  return (
    !w.stopped &&
    !w.pause &&
    w.wakes < 5 &&
    w.events.length > 0 &&
    !outstanding(w) &&
    (!w.last || now - w.last.at >= 300000)
  );
}
export function fresh(cursor: Cursor | null, event: Pick<Comment, "at" | "id">) {
  return (
    !!cursor &&
    (event.at > cursor.at ||
      (event.at === cursor.at && !cursor.overflow && !cursor.ids.includes(event.id)))
  );
}
export function stop(w: Watch, reason: string) {
  w.stopped = reason;
  w.pause = undefined;
  w.events = [];
  w.failed = [];
  w.cursor = null;
}
export function updateHead(w: Watch, head: string) {
  if (w.head === head) return;
  w.head = head;
  w.failed = [];
  w.overflow = false;
  w.missing = false;
  w.events = w.events.filter((e) => e.kind !== "failure");
}
export function failedCheck(check: Check) {
  return check.state === "failed" && check.result !== "needs-action";
}

export function observe(w: Watch, read: Reading, ended: boolean) {
  const { pull, checks, comments } = read;
  const head = pull.headCommit;
  if (pull.state === "merged" || pull.state === "closed") {
    stop(w, pull.state);
    return;
  }
  const counts = pull.checks.counts;
  if (ended && w.last && !outstanding(w)) {
    const changed = w.last.failure && head !== w.last.head;
    if (
      changed &&
      counts.passed > 0 &&
      !counts.pending &&
      !counts.failed &&
      !read.missing &&
      !read.incompleteChecks
    )
      w.wakes = 0;
    else if (w.wakes === 5 && !(changed && counts.pending)) {
      stop(w, "five-wakes");
      return;
    }
  }
  updateHead(w, head);
  const failing = checks.filter(failedCheck);
  if (!read.missing && !read.incompleteChecks) {
    const ids = new Set(failing.map((c) => c.id));
    w.events = w.events.filter((e) => e.kind !== "failure" || ids.has(e.id));
  }
  const failures = failing.filter((c) => !w.failed.includes(c.id));
  if (w.overflow || w.failed.length + failures.length > 1000) return "overflow";
  for (const { id, at, name, run, job } of failures) {
    w.failed.push(id);
    w.events.push({ kind: "failure", id, at, name, run, job });
  }
  w.missing ||= read.missing;
  const baseline = w.cursor;
  if (baseline) w.more ||= read.more;
  const cursor = (w.cursor ??= { at: -1, ids: [] });
  let added = failures.length;
  for (const event of comments) {
    if (fresh(baseline, event) && event.body !== undefined) {
      w.events.push(event);
      added++;
    }
    if (event.at > cursor.at) {
      cursor.at = event.at;
      cursor.ids = [];
      cursor.overflow = false;
    }
    if (event.at === cursor.at && !cursor.overflow && !cursor.ids.includes(event.id)) {
      if (cursor.ids.length === 50) {
        cursor.overflow = true;
        w.more = true;
      } else cursor.ids.push(event.id);
    }
  }
  w.events.sort((a, b) => a.at - b.at);
  if (w.events.length > 50)
    w.dropped = Math.min(99999, w.dropped + w.events.splice(0, w.events.length - 50).length);
  return added;
}
