import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  pullSourceSchema,
  linkWordSchema,
  maxSessionLinks,
  pullRequestSchema,
  pullRequestSummarySchema,
  type LinkedPullRequest,
  type PullRequestSummary,
} from "@whaleshark/protocol";
import type { ForgeRepository, PullDetails } from "./forge.ts";
import {
  linksSummary,
  mainPull,
  type Checkout,
  type LinkKey,
  type LinkKind,
  type PullPlace,
  type PullSummaries,
} from "./link-state.ts";
import { clearManualRestore } from "./merge-archive.ts";
import { MethodError } from "./method-error.ts";

export interface NewPullLink {
  forge: string;
  repository: ForgeRepository;
  linkedAt: number;
  pullRequest: LinkedPullRequest;
  /** An absent field keeps what is stored. */
  details?: PullDetails;
}

export interface StoredPullRequest extends NewPullLink {
  id: number;
  details: PullDetails;
}

export interface NewIssueLink extends LinkKey {
  url: string | null;
  title: string;
  state: "open" | "closed";
  linkedBy: string;
  linkedAt: number;
  checkedAt: number;
}

export interface StoredIssue extends NewIssueLink {
  id: number;
}

/**
 * `update` changes only what is linked. `found` also links, unless the item was unlinked before or
 * the session is full. `named` always links, and fails when the session is full.
 */
export type LinkMode = "update" | "found" | "named";

export const linkColumns = `(SELECT json_group_array(json_object('id', l.id, 'forge', l.forge,
    'repository', json_object('host', l.host, 'owner', l.owner, 'name', l.name),
    'linkedAt', l.linked_at, 'linkedBy', l.linked_by, 'checkedAt', l.checked_at,
    'number', l.number, 'title', l.title, 'state', l.state, 'head', l.head, 'base', l.base,
    'checks', json_extract(l.checks, '$.summary'), 'details', json(l.details),
    'held', json_extract(l.checks, '$.held'),
    'summary', json(l.summary), 'watch', json(lw.summary)))
    FROM session_pull_requests l LEFT JOIN pull_request_watches lw ON lw.link = l.id
    WHERE l.session_id = s.id) AS pulls,
  (SELECT json_group_array(json_object('number', i.number, 'title', i.title)) FROM session_issues i WHERE i.session_id = s.id) AS issues,
  s.checkout`;

const tables = { pullRequest: "session_pull_requests", issue: "session_issues" };
const sameItem =
  "session_id = ? AND forge = ? AND host = ? AND owner = ? AND name = ? AND number = ?";

function keyValues(session: string, { forge, repository, number }: LinkKey) {
  return [session, forge, repository.host, repository.owner, repository.name, number];
}

export function pullKey({
  forge,
  repository,
  pullRequest: { number },
}: Pick<NewPullLink, "forge" | "repository" | "pullRequest">): LinkKey {
  return { forge, repository, number };
}

export function pullPlace(link: StoredPullRequest): PullPlace & { link: StoredPullRequest } {
  const { id, forge, repository, linkedAt, details, pullRequest } = link;
  const { number, state, checks, head, base, linkedBy, checkedAt } = pullRequest;
  return {
    id,
    forge,
    repository,
    linkedAt,
    details,
    number,
    state,
    checks: checks.summary,
    waiting: !!checks.held && checks.held === checks.counts.failed,
    head,
    base,
    linkedBy,
    checkedAt,
    link,
  };
}

function storedCheckout(value: unknown, branch: unknown): Checkout {
  if (typeof value === "string") return JSON.parse(value) as Checkout;
  return { branch: typeof branch === "string" ? branch : null };
}

export function pullSummaries(row: Record<string, unknown>): PullSummaries {
  const pulls = JSON.parse(String(row.pulls)) as (PullPlace & {
    title: string;
    summary: PullRequestSummary;
    held?: number;
    watch: unknown;
  })[];
  for (const pull of pulls) if (pull.held) pull.waiting = pull.held === pull.summary.failed;
  const checkout = storedCheckout(row.checkout, row.worktree_branch);
  const main = mainPull(pulls, checkout);
  const issues = JSON.parse(String(row.issues)) as { number: number; title: string }[];
  const links = linksSummary(pulls, issues.length);
  const branch = row.checkout ? checkout.branch : null;
  const search = {
    ...(branch && { branch }),
    links: [...pulls.map(({ number, title }) => ({ number, title })), ...issues],
  };
  return {
    ...((branch || links) && { search }),
    pullRequest: main
      ? pullRequestSummarySchema.parse({
          ...main.summary,
          ...(main.held && { held: main.held }),
          ...(main.state === "open" && main.details.landing && { landing: true }),
          watch: main.watch,
        })
      : null,
    ...(links && { links: { ...links, state: links.state && linkWordSchema.parse(links.state) } }),
  };
}

function repositoryOf(row: Record<string, unknown>) {
  return { host: String(row.host), owner: String(row.owner), name: String(row.name) };
}

function storedPull(row: Record<string, unknown>): StoredPullRequest {
  const checks: unknown = JSON.parse(String(row.checks));
  return {
    id: Number(row.id),
    forge: String(row.forge),
    repository: repositoryOf(row),
    linkedAt: Number(row.linked_at),
    details: JSON.parse(String(row.details)) as PullDetails,
    pullRequest: pullRequestSchema.parse({
      ...row,
      headCommit: row.head_commit,
      linkedBy: row.linked_by,
      checkedAt: row.checked_at,
      checks,
    }),
  };
}

function storedIssue(row: Record<string, unknown>): StoredIssue {
  return {
    id: Number(row.id),
    forge: String(row.forge),
    repository: repositoryOf(row),
    number: Number(row.number),
    url: typeof row.url === "string" ? row.url : null,
    title: String(row.title),
    state: row.state === "closed" ? "closed" : "open",
    linkedBy: String(row.linked_by),
    linkedAt: Number(row.linked_at),
    checkedAt: Number(row.checked_at),
  };
}

function definedFields(details: PullDetails | undefined): PullDetails {
  return Object.fromEntries(
    Object.entries(details ?? {}).filter(([, value]) => value !== undefined),
  );
}

export class LinkStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS session_pull_sources (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      source TEXT NOT NULL
    ) STRICT`);
  }

  pullSource(session: string) {
    const row = this.#db
      .prepare("SELECT source FROM session_pull_sources WHERE session_id=?")
      .get(session);
    return row && pullSourceSchema.parse(JSON.parse(String(row.source)));
  }

  pulls(session: string): StoredPullRequest[] {
    return this.#db
      .prepare("SELECT * FROM session_pull_requests WHERE session_id = ? ORDER BY linked_at, id")
      .all(session)
      .map(storedPull);
  }

  pull(session: string, key: LinkKey): StoredPullRequest | undefined {
    const row = this.#db
      .prepare(`SELECT * FROM session_pull_requests WHERE ${sameItem}`)
      .get(...keyValues(session, key));
    return row && storedPull(row);
  }

  pullById(id: number): (StoredPullRequest & { session: string }) | undefined {
    const row = this.#db.prepare("SELECT * FROM session_pull_requests WHERE id = ?").get(id);
    return row && { ...storedPull(row), session: String(row.session_id) };
  }

  issues(session: string): StoredIssue[] {
    return this.#db
      .prepare("SELECT * FROM session_issues WHERE session_id = ? ORDER BY linked_at DESC, id DESC")
      .all(session)
      .map(storedIssue);
  }

  checkout(session: string): Checkout {
    const row = this.#db
      .prepare(
        "SELECT s.checkout, w.branch FROM sessions s LEFT JOIN worktrees w ON w.id = s.worktree_id WHERE s.id = ?",
      )
      .get(session);
    return storedCheckout(row?.checkout, row?.branch);
  }

  setCheckout(session: string, checkout: Checkout) {
    const text = JSON.stringify(checkout);
    return (
      this.#db
        .prepare("UPDATE sessions SET checkout = ? WHERE id = ? AND checkout IS NOT ?")
        .run(text, session, text).changes > 0
    );
  }

  main(session: string): StoredPullRequest | undefined {
    return mainPull(this.pulls(session).map(pullPlace), this.checkout(session))?.link;
  }

  summaries(session: string): PullSummaries {
    return pullSummaries(
      this.#db
        .prepare(
          `SELECT ${linkColumns}, w.branch AS worktree_branch
           FROM sessions s LEFT JOIN worktrees w ON w.id = s.worktree_id WHERE s.id = ?`,
        )
        .get(session)!,
    );
  }

  /** Whether the item may be linked, as `mode` says. It fails when a named item does not fit. */
  #admit(session: string, kind: LinkKind, key: LinkKey, mode: LinkMode) {
    if (mode === "update") return false;
    const values = keyValues(session, key);
    const same = `kind = ? AND ${sameItem}`;
    if (mode === "found") {
      const unlinked = this.#db
        .prepare(`SELECT 1 FROM session_unlinked WHERE ${same}`)
        .get(kind, ...values);
      if (unlinked) return false;
    }
    if (this.full(session, kind)) {
      if (mode === "found") return false;
      throw new MethodError(
        errorCode.limitReached,
        `This session already has ${maxSessionLinks} linked ${kind === "issue" ? "issues" : "pull requests"}. Unlink one first.`,
      );
    }
    this.#db.prepare(`DELETE FROM session_unlinked WHERE ${same}`).run(kind, ...values);
    return true;
  }

  full(session: string, kind: LinkKind) {
    const row = this.#db
      .prepare(`SELECT count(*) AS n FROM ${tables[kind]} WHERE session_id = ?`)
      .get(session);
    return Number(row?.n) >= maxSessionLinks;
  }

  /** Whether a found item could be linked now. */
  open(session: string, kind: LinkKind, key: LinkKey) {
    const values = keyValues(session, key);
    const has = (table: string, condition: string, ...rest: string[]) =>
      this.#db
        .prepare(`SELECT 1 FROM ${table} WHERE ${condition}${sameItem}`)
        .get(...rest, ...values) !== undefined;
    return (
      !has(tables[kind], "") &&
      !has("session_unlinked", "kind = ? AND ", kind) &&
      !this.full(session, kind)
    );
  }

  /** Returns undefined when `mode` does not let it link. */
  savePull(session: string, link: NewPullLink, mode: LinkMode): number | undefined {
    const key = pullKey(link);
    const old = this.pull(session, key);
    if (!old && !this.#admit(session, "pullRequest", key, mode)) return undefined;
    const { pullRequest: pull } = link;
    const kept = old && mode !== "named" ? old : undefined;
    const sameHead = old?.pullRequest.headCommit === pull.headCommit;
    const details = {
      ...old?.details,
      ...(!sameHead && { mergeable: "unknown" as const }),
      ...definedFields(link.details),
    };
    const values = [
      pull.url,
      pull.title,
      pull.state,
      pull.head,
      pull.base,
      pull.headCommit,
      JSON.stringify(pull.checks),
      JSON.stringify(details),
      kept?.pullRequest.linkedBy ?? pull.linkedBy,
      kept?.linkedAt ?? link.linkedAt,
      pull.checkedAt,
    ];
    const names =
      "url, title, state, head, base, head_commit, checks, details, linked_by, linked_at, checked_at";
    if (old) {
      this.#db
        .prepare(
          `UPDATE session_pull_requests SET (${names}) = (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) WHERE id = ?`,
        )
        .run(...values, old.id);
      if (
        (pull.state === "merged" || pull.state === "closed") &&
        old.pullRequest.state !== pull.state
      )
        clearManualRestore(this.#db, session);
      return old.id;
    }
    const row = this.#db
      .prepare(
        `INSERT INTO session_pull_requests (session_id, forge, host, owner, name, number, ${names})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .get(...keyValues(session, key), ...values);
    const id = Number(row!.id);
    if (pull.state === "merged" || pull.state === "closed")
      clearManualRestore(this.#db, session, id);
    return id;
  }

  saveIssue(session: string, issue: NewIssueLink, mode: LinkMode) {
    const { url, title, state, linkedBy, linkedAt, checkedAt } = issue;
    const values = keyValues(session, issue);
    const linked = this.#db
      .prepare(`SELECT id FROM session_issues WHERE ${sameItem}`)
      .get(...values);
    if (linked) {
      this.#db
        .prepare(
          "UPDATE session_issues SET url = ?, title = ?, state = ?, checked_at = ? WHERE id = ?",
        )
        .run(url, title, state, checkedAt, linked.id!);
      if (mode === "named")
        this.#db
          .prepare("UPDATE session_issues SET linked_by = ?, linked_at = ? WHERE id = ?")
          .run(linkedBy, linkedAt, linked.id!);
      return;
    }
    if (!this.#admit(session, "issue", issue, mode)) return;
    this.#db
      .prepare(
        `INSERT INTO session_issues (session_id, forge, host, owner, name, number, url, title, state,
         linked_by, linked_at, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(...values, url, title, state, linkedBy, linkedAt, checkedAt);
  }

  /** Returns false when it was not linked. */
  remove(session: string, kind: LinkKind, key: LinkKey) {
    const values = keyValues(session, key);
    const { changes } = this.#db
      .prepare(`DELETE FROM ${tables[kind]} WHERE ${sameItem}`)
      .run(...values);
    if (!changes) return false;
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO session_unlinked (kind, session_id, forge, host, owner, name, number)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(kind, ...values);
    return true;
  }

  /** What the session was started from, until it is linked. */
  startedFrom(session: string) {
    const row = this.#db
      .prepare(
        "SELECT kind, number, created FROM session_forge_items WHERE session_id = ? AND linked = 0",
      )
      .get(session);
    return (
      row && {
        kind: row.kind === "issue" ? ("issue" as const) : ("pullRequest" as const),
        number: Number(row.number),
        created: Number(row.created),
      }
    );
  }

  startedFromLinked(session: string) {
    this.#db.prepare("UPDATE session_forge_items SET linked = 1 WHERE session_id = ?").run(session);
  }
}
