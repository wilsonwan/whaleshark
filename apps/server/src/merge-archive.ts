import type { DatabaseSync } from "node:sqlite";
import type { ParsedParams, SettingsValues } from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
const delay = { now: 0, day, week: 7 * day };

const mergedLink = "json_array(session_id,forge,lower(host),lower(owner),lower(name),number)";

export function restored(db: DatabaseSync, id: string, now: number, manual = false) {
  if (manual) activity(db, id, now);
  const merged = manual
    ? db
        .prepare(`WITH RECURSIVE tree(id) AS (
        SELECT ? UNION SELECT sessions.id FROM sessions JOIN tree ON sessions.parent_id=tree.id
      ) SELECT json_group_array(${mergedLink}) AS links FROM session_pull_requests
      WHERE session_id IN (SELECT id FROM tree) AND state IN ('merged','closed') HAVING count(*)>0`)
        .get(id)?.links
    : undefined;
  db.prepare(
    "INSERT INTO settings(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value WHERE settings.value<>'-1'",
  ).run("restored/" + id, merged ?? String(now));
}

export function wroteAgain(db: DatabaseSync, id: string, wasArchived: boolean) {
  if (wasArchived) restored(db, id, 0);
  db.prepare("UPDATE settings SET value='-1' WHERE name=?").run("restored/" + id);
}

const sessionAndParents = `WITH RECURSIVE tree(id) AS (
    SELECT ? UNION SELECT parent_id FROM sessions JOIN tree ON sessions.id=tree.id WHERE parent_id IS NOT NULL
  )`;

export function clearManualRestore(db: DatabaseSync, id: string, addedLink?: number) {
  db.prepare(`${sessionAndParents} UPDATE settings SET value='0'
    WHERE name IN (SELECT 'restored/'||id FROM tree) AND value LIKE '[%'
    AND NOT EXISTS(SELECT 1 FROM json_each(settings.value) j JOIN session_pull_requests p
      ON p.id=? AND j.value=${mergedLink})`).run(id, addedLink ?? null);
}

function activity(db: DatabaseSync, id: string, now: number) {
  db.prepare("INSERT OR REPLACE INTO settings(name,value) VALUES(?,?)").run(
    "activity/" + id,
    String(now),
  );
}

export function archiveActivity(db: DatabaseSync, id: string, now: number) {
  activity(db, id, now);
  db.prepare(`${sessionAndParents} INSERT OR REPLACE INTO settings(name,value)
  SELECT 'merged/'||session_id,? FROM session_pull_requests
  WHERE session_id IN (SELECT id FROM tree)
  GROUP BY session_id HAVING min(state='merged')`).run(id, String(now));
}

export function recordMerge(db: DatabaseSync, id: string, now: number, previous: number) {
  const row = db
    .prepare(
      "SELECT count(*) AS total, sum(state='merged') AS merged FROM session_pull_requests WHERE session_id=?",
    )
    .get(id);
  const name = "merged/" + id;
  if (row?.total && row.total === row.merged)
    db.prepare(
      "INSERT INTO settings(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value WHERE ?>?",
    ).run(name, String(now), row.total, previous);
  else db.prepare("DELETE FROM settings WHERE name=?").run(name);
}

interface Options {
  db: DatabaseSync;
  clock: SessionClock;
  sessions: Pick<Sessions, "canArchiveAfterMerge" | "canAutomaticallyArchive" | "archive">;
  settings: () => Pick<
    SettingsValues,
    | "archiveAfterMerge"
    | "archiveInactive"
    | "archiveIdleDays"
    | "archiveKeepPullRequests"
    | "archiveOnClose"
  >;
  refresh: (session: string) => void;
  fail: (error: unknown) => void;
}

export class MergeArchive {
  #options: Options;
  #timer: unknown;
  #started = false;
  #last = new Map<string, number>();
  #recentRefreshes: number[] = [];
  constructor(options: Options) {
    this.#options = options;
  }
  start() {
    this.#started = true;
    this.changed();
  }
  close() {
    this.#started = false;
    this.#options.clock.clearTimeout(this.#timer);
  }
  changed() {
    if (!this.#started) return;
    this.#options.clock.clearTimeout(this.#timer);
    const { archiveAfterMerge = "off", archiveInactive, archiveOnClose } = this.#options.settings();
    if (archiveAfterMerge !== "off" || archiveInactive || archiveOnClose) this.#schedule(0);
  }
  #schedule(ms: number) {
    const { clock, fail } = this.#options;
    this.#timer = clock.setTimeout(() => {
      if (!this.#started) return;
      try {
        this.#schedule(minute);
        this.#check();
      } catch (error) {
        fail(error);
      }
    }, ms);
  }
  unsent({ device, sessions }: ParsedParams<"sessions.unsent">) {
    const { db, sessions: owner, fail } = this.#options;
    const name = "unsent/" + device;
    const pending = new Set(sessions);
    const old = db.prepare("SELECT value FROM settings WHERE name=?").get(name);
    if (old)
      for (const id of JSON.parse(String(old.value)) as string[]) {
        if (!pending.has(id)) archiveActivity(db, id, this.#options.clock.now());
      }
    if (sessions.length)
      db.prepare("INSERT OR REPLACE INTO settings(name,value) VALUES(?,?)").run(
        name,
        JSON.stringify(sessions),
      );
    else db.prepare("DELETE FROM settings WHERE name=?").run(name);
    for (const session of pending) {
      const auto = db
        .prepare(`SELECT root.id FROM sessions s
        JOIN sessions root ON root.archive_group=s.archive_group AND root.parent_id IS NULL
        JOIN settings a ON a.name='autoArchive/'||root.id
        WHERE s.id=? AND s.archive_group=json_extract(a.value,'$') AND s.archived_at IS NOT NULL`)
        .get(session);
      if (auto)
        void owner
          .archive({ session: String(auto.id), archived: false, offlineDraft: true })
          .catch((error: unknown) => {
            if (!(error instanceof MethodError)) fail(error);
          });
    }
    this.changed();
    return {};
  }

  #unsent() {
    const { db } = this.#options;
    return new Set(
      db
        .prepare(
          "SELECT j.value AS id FROM settings s,json_each(s.value) j WHERE s.name GLOB 'unsent/*'",
        )
        .all()
        .map((row) => String(row.id)),
    );
  }

  #roots() {
    return this.#options.db
      .prepare(
        "SELECT id FROM sessions WHERE parent_id IS NULL AND archived_at IS NULL AND pinned_at IS NULL",
      )
      .all()
      .map((row) => String(row.id));
  }

  #inactive(
    id: string,
    proposal: ParsedParams<"sessions.previewArchive">,
    unsent: ReadonlySet<string>,
  ) {
    return (
      proposal.archiveInactive &&
      this.#options.sessions.canAutomaticallyArchive(
        id,
        this.#options.clock.now() - proposal.archiveIdleDays * day,
        unsent,
        proposal.archiveKeepPullRequests ? "without-pulls" : "inactive",
      )
    );
  }

  preview(proposal: ParsedParams<"sessions.previewArchive">) {
    const unsent = this.#unsent();
    return { count: this.#roots().filter((id) => this.#inactive(id, proposal, unsent)).length };
  }

  #refresh(now: number) {
    const { db, refresh } = this.#options;
    const rows = db
      .prepare(`SELECT s.id, s.parent_id, min(p.state='merged') AS merged, max(p.checked_at) AS checked FROM sessions s JOIN session_pull_requests p ON p.session_id=s.id
      WHERE s.archived_at IS NULL AND s.pinned_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM mission_sessions WHERE session=s.id)
      AND NOT EXISTS(SELECT 1 FROM settings WHERE name='restored/'||s.id AND value='-1')
      GROUP BY s.id`)
      .all();
    const checked = (row: Record<string, unknown>) =>
      Math.max(Number(row.checked), this.#last.get(String(row.id)) ?? 0);
    rows.sort((a, b) => checked(a) - checked(b));
    const merged = new Set<string>();
    this.#recentRefreshes = this.#recentRefreshes.filter((at) => now - at < minute);
    for (const row of rows) {
      const id = String(row.id);
      if (!row.merged) {
        if (this.#recentRefreshes.length < 4 && now - checked(row) >= 5 * minute) {
          this.#last.set(id, now);
          this.#recentRefreshes.push(now);
          refresh(id);
        }
        continue;
      }
      this.#last.delete(id);
      if (row.parent_id === null) merged.add(id);
    }
    return merged;
  }

  #check() {
    const { db, clock, sessions, fail } = this.#options;
    const settings = this.#options.settings();
    const when = settings.archiveAfterMerge;
    const now = clock.now();
    const merge = when && when !== "off" ? now - delay[when] : undefined;
    const merged =
      merge !== undefined || settings.archiveOnClose ? this.#refresh(now) : new Set<string>();
    const unsent = this.#unsent();
    const proposal = {
      archiveInactive: settings.archiveInactive ?? false,
      archiveIdleDays: settings.archiveIdleDays ?? 7,
      archiveKeepPullRequests: settings.archiveKeepPullRequests ?? false,
    };
    const candidates = proposal.archiveInactive || settings.archiveOnClose ? this.#roots() : merged;
    for (const id of candidates) {
      if (
        !this.#inactive(id, proposal, unsent) &&
        !(settings.archiveOnClose && sessions.canAutomaticallyArchive(id, now, unsent, "close")) &&
        !(merge !== undefined && merged.has(id) && sessions.canArchiveAfterMerge(id, merge, unsent))
      )
        continue;
      void sessions
        .archive({ session: id, archived: true }, () => {
          db.prepare(
            `INSERT OR REPLACE INTO settings(name,value) SELECT 'autoArchive/'||id,json_quote(archive_group) FROM sessions WHERE id=?`,
          ).run(id);
        })
        .catch((error: unknown) => {
          if (!(error instanceof MethodError)) fail(error);
        });
    }
  }
}
