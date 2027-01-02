import { z } from "zod";
import { requireDurableWrite } from "./full-disk.ts";
import { bestEffort } from "./best-effort.ts";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  hostPathKey,
  hostPathKind,
  type SessionSearch,
  type PullSource,
  type LinksSummary,
  quoteLinksSchema,
  maxQuoteLinks,
  type QuoteLink,
  type PullRequestSummary,
  maxArchivedPageSessions,
  untilWoken,
  maxItemBytes,
  timelineItemSchema,
  maxCatchUpBytes,
  maxCatchUpItems,
  maxPageBytes,
  maxEditsPageItems,
  maxPageItems,
  permissionModes,
  permissionModeSchema,
  planStepSchema,
  proofItemSchema,
  readAwaySession,
  maxPlanSteps,
  worktreeStateSchema,
  type Forwarded,
  type PermissionMode,
  type PlanStep,
  type SessionContext,
  type SessionEntity,
  type SessionState,
  type TimelineItem,
  type WorktreeBase,
  type WorktreeState,
} from "@whaleshark/protocol";

import type { ConversationPoint } from "./adapter.ts";
import { isStoredCodexMark } from "./codex-marks.ts";
import type { WentBack } from "./going-back/store.ts";
import { readForwarded } from "./missions/passed-on.ts";
import { LinkStore, linkColumns, pullSummaries } from "./link-store.ts";

export type EarlierAgent = NonNullable<SessionEntity["data"]["earlierAgents"]>[number];

export interface SessionRecord {
  comparison?: { id: string; agent: string; model: string };
  schedule?: string;
  /** The person put it among their sessions, though a run of `schedule` started it. */
  kept?: boolean;
  /** A session of this server, or the `awaySessionId` of one on another computer. */
  startedBy?: string | null;
  /** How deep the session on the other computer is that started this one. */
  awayDepth?: number;
  /** Another computer has a say in what it does now. Until a person writes to it again. */
  guidedFromAway?: boolean;
  parent?: string | null;
  archiveGroup?: string | null;
  id: string;
  project: string;
  agent: string;
  /** Latest first, each once and without `agent`. Absent when there are none. */
  earlierAgents?: readonly EarlierAgent[];
  title: string;
  state: SessionState;
  created: number;
  lastActivity: number;
  /** The session's sequence number: the last `seq` or `rev` it gave. It only grows. */
  seq: number;
  reference: string | undefined;
  pendingHandover?: number;
  /** The conversation that the agent's next one starts as a copy of. Only without `reference`. */
  copyOf?: { reference: string; upTo?: ConversationPoint };
  /** It went back to an earlier message, and the agent has not taken a new one since. */
  wentBack?: WentBack;
  mode: PermissionMode;
  /** Grows by one at every change of the session's queue. */
  queueVersion: number;
  fast?: boolean;
  contextTier?: string;
  copilotAgent?: string;
  ultracode?: boolean;
  model: string | null;
  /** Null whenever `model` is. */
  thinkingLevel: string | null;
  context: SessionContext | null;
  /** Absent until the agent reports a plan. */
  plan?: readonly PlanStep[];
  titleByUser: boolean;
  unread: Unread;
  pinnedAt: number | null;
  neverAutoArchive?: boolean;
  snoozedUntil: number | null;
  /** When its snooze last ended by the clock. Absent from the next snooze on. */
  wokeAt?: number;
  limit?: { resetsAt: number | null };
  continueAt: number | null;
  continueCount: number;
  archivedAt: number | null;
  pullRequest: PullRequestSummary | null;
  links?: LinksSummary;
  search?: SessionSearch;
  worktree: SessionWorktree | null;
}

export interface SessionWorktree {
  cleaned?: true;
  id: string;
  branch: string;
  state: WorktreeState;
  /** The worktree's top folder, a real path. */
  folder: string;
  /** The folder the session runs in: `folder` plus the project's path in its repository. */
  sessionFolder: string;
  /** The real path of the repository's common Git folder. */
  repository: string;
  /** The session that the worktree was made for, on a copy of that session, which shares it. */
  owner?: string;
}

/** The folders and branches of the worktree records not `removed`, whatever their state. */
export function heldWorktreeNames(db: DatabaseSync): {
  folder(folder: string, except?: string): boolean;
  branch(repository: string, branch: string, except: string): boolean;
} {
  const holds = (condition: string, ...values: string[]) =>
    db
      .prepare(`SELECT 1 FROM worktrees WHERE state <> 'removed' AND ${condition}`)
      .get(...values) !== undefined;
  return {
    folder: (folder, except = "") =>
      hostPathKind(folder) === "drive"
        ? db
            .prepare("SELECT folder FROM worktrees WHERE state <> 'removed' AND id <> ?")
            .all(except)
            .some((row) => hostPathKey(String(row.folder)) === hostPathKey(folder))
        : holds("folder = ? AND id <> ?", folder, except),
    branch: (repository, branch, except) =>
      hostPathKind(repository) === "drive"
        ? db
            .prepare(
              "SELECT repository FROM worktrees WHERE state <> 'removed' AND branch = ? AND id <> ?",
            )
            .all(branch, except)
            .some((row) => hostPathKey(String(row.repository)) === hostPathKey(repository))
        : holds("repository = ? AND branch = ? AND id <> ?", repository, branch, except),
  };
}

export interface StoredWorktree {
  id: string;
  project: string;
  session: string | null;
  repository: string;
  folder: string;
  sessionFolder: string;
  branch: string;
  base: WorktreeBase;
  baseCommit: string;
  state: WorktreeState | "creating";
  created: number;
  removed: number | null;
  lastTurnEnd: number | null;
}

/**
 * Why a session is unread: activity, with the session's `seq` once the change committed, or the
 * user's own mark with a negative revision (zero for older marks). Null when it is read.
 */
export type Unread = { by: "activity" | "user"; seq: number } | null;

export interface ArchivedRow {
  record: SessionRecord & { archivedAt: number };
  projectName: string;
}

export type QueueKind = "follow-up" | "steer" | "pending" | "held";

export const movedSchedule = "moved";

export interface QueuedEntry {
  revision?: number;
  job?: string;
  watch?: string;
  id: string;
  kind: QueueKind;
  at: number;
  schedule?: string;
  scheduledBy?: string;
  origin?: { session: string; ceiling: PermissionMode; hops: number };
  /** The coordinator of a project passed on the words of the person. */
  forwarded?: Forwarded;
  /** It is only for the turn that runs, and goes when that turn ends without it. */
  passing?: true;
  /** It is for an agent that knows nothing of the messages before it. */
  fresh?: true;
}

/** A stored item: its JSON, with what the server reads without parsing it. */
export interface StoredItem {
  seq: number;
  id: string;
  rev: number;
  /** Whether it is still streaming or running. */
  open: boolean;
  /** The whole item, encoded as JSON. */
  body: string;
}

/** A page of a timeline, as stored: each item's JSON, oldest first. */
export interface StoredPage {
  bodies: string[];
  older: boolean;
}

/** Where the items of one kind of conversation are kept. */
export type TimelineStore = Pick<
  SessionStore,
  "db" | "insertItem" | "updateItem" | "linkRun" | "changedSince" | "page"
>;

export function withRunChild(body: string, child: unknown): string {
  return typeof child === "string" ? JSON.stringify({ ...JSON.parse(body), child }) : body;
}

function hidesMark(item: TimelineItem) {
  return item.kind === "agent" && isStoredCodexMark(item.author, item.text);
}

const agentMessages = `FROM timeline_items
  WHERE session_id = ? AND json_extract(body, '$.kind') = 'agent'`;

export const lastAnswerQuery = `
  SELECT seq, json_extract(body, '$.author') AS author,
    CASE WHEN instr(body, '::') THEN json_extract(body, '$.text')
      ELSE substr(json_extract(body, '$.text'), 1, 4000) END AS text
  ${agentMessages}
    AND trim(json_extract(body, '$.text'), char(9, 10, 13, 32)) <> ''
  ORDER BY seq DESC`;

export function lastVisibleMessage(statement: StatementSync, session: string) {
  for (const { seq, author, text } of statement.iterate(session)) {
    if (!isStoredCodexMark(author, text)) return { seq: Number(seq), text: String(text) };
  }
  return null;
}

function* visibleBodies(rows: Iterable<Record<string, unknown>>) {
  for (const row of rows) {
    const body = String(row.body);
    if (body.includes("::") && hidesMark(JSON.parse(body) as TimelineItem)) continue;
    yield withRunChild(body, row.child_id);
  }
}

/** The bodies of the rows, or undefined when there are more than a client takes to catch up. */
export function catchUp(rows: Iterable<Record<string, unknown>>): string[] | undefined {
  const bodies: string[] = [];
  let bytes = 0;
  for (const body of visibleBodies(rows)) {
    bytes += Buffer.byteLength(body) + 1;
    if (bodies.length === maxCatchUpItems || bytes > maxCatchUpBytes) return undefined;
    bodies.push(body);
  }
  return bodies;
}

/** A page, oldest first, of rows given newest first. No more rows than the page needs are read. */
export function pageOf(
  rows: Iterable<Record<string, unknown>>,
  maxItems = maxPageItems,
): StoredPage {
  const bodies: string[] = [];
  let bytes = 0;
  let older = false;
  for (const body of visibleBodies(rows)) {
    const size = Buffer.byteLength(body) + 1;
    if (bodies.length === maxItems || (bodies.length > 0 && bytes + size > maxPageBytes)) {
      older = true;
      break;
    }
    bodies.push(body);
    bytes += size;
  }
  return { bodies: bodies.reverse(), older };
}

/**
 * Runs a change in one transaction, started with `BEGIN IMMEDIATE`. When it or its commit fails,
 * nothing is kept and the error goes on.
 */
export function inTransaction<T>(db: DatabaseSync, change: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = change();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    bestEffort(() => {
      if (db.isTransaction) db.exec("ROLLBACK");
    });
    throw error;
  }
}

export function inDurableTransaction<T>(db: DatabaseSync, change: () => T): T {
  return inTransaction(db, () => {
    requireDurableWrite(db);
    return change();
  });
}

export function folderOwner(db: DatabaseSync, id: string) {
  const row = db
    .prepare(`WITH RECURSIVE owners(id,parent_id,worktree_id,depth) AS (
    SELECT id,parent_id,worktree_id,0 FROM sessions WHERE id=?
    UNION ALL
    SELECT s.id,s.parent_id,s.worktree_id,o.depth+1 FROM sessions s JOIN owners o ON o.parent_id=s.id
    WHERE o.worktree_id IS NULL AND o.depth<8
  ) SELECT id FROM owners ORDER BY depth DESC LIMIT 1`)
    .get(id);
  return row ? String(row.id) : id;
}

const sessionColumns =
  "id, project_id, agent, title, state, created, last_activity, seq, agent_reference, mode, queue_version, model, thinking_level, context_used, context_limit, plan, title_by_user, unread_by, unread_seq, pinned_at, snoozed_until, archived_at, continue_at, continue_count";

const sessionAndWorktreeColumns = `${sessionColumns
  .split(", ")
  .concat(
    "earlier_agents",
    "started_by",
    "started_away",
    "started_away_depth",
    "guided_away",
    "parent_id",
    "archive_group",
    "pending_handover",
    "schedule_id",
    "kept",
    "copy_of",
    "went_back",
  )
  .map((column) => `s.${column}`)
  .join(
    ", ",
  )}, compared.batch AS comparison_id, compared.agent AS comparison_agent,compared.model AS comparison_model, EXISTS(SELECT 1 FROM settings WHERE name='neverAutoArchive/'||s.id AND value='true') AS never_auto_archive, copilot.tier, copilot.agent_id, choices.fast, choices.ultracode, woken.at AS woke_at, CASE WHEN s.state = 'error' THEN
    (SELECT json_extract(body, '$.limit') FROM timeline_items WHERE session_id = s.id
      AND json_extract(body, '$.kind') IN ('turn-end','agent-switch') ORDER BY seq DESC LIMIT 1)
    END AS last_limit, ${linkColumns}, s.worktree_id, w.branch AS worktree_branch, w.state AS worktree_state,
    (SELECT cleaned FROM worktree_restore WHERE worktree_id = w.id) AS worktree_cleaned, w.folder AS worktree_folder, w.session_folder AS worktree_session_folder, w.repository AS worktree_repository, w.session_id AS worktree_owner`;

const sessionsAndWorktrees =
  "sessions s LEFT JOIN model_comparisons compared ON compared.session = s.id LEFT JOIN session_copilot_options copilot ON copilot.session_id = s.id LEFT JOIN session_model_choices choices ON choices.session_id = s.id LEFT JOIN session_wakes woken ON woken.session_id = s.id LEFT JOIN worktrees w ON w.id = s.worktree_id";

const worktreeColumns =
  "id, project_id, session_id, repository, folder, session_folder, branch, base, base_commit, state, created, removed, last_turn_end";

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

const storedPlanSchema = z.array(planStepSchema).max(maxPlanSteps);

function storedPlan(value: unknown): { plan?: readonly PlanStep[] } {
  if (typeof value !== "string") return {};
  try {
    const plan = storedPlanSchema.safeParse(JSON.parse(value));
    return plan.success ? { plan: plan.data } : {};
  } catch {
    return {};
  }
}

function storedUnread(by: unknown, seq: unknown): Unread {
  if (by === "user" || by === "activity") return { by, seq: Number(seq) };
  return null;
}

function sessionRecord(row: Record<string, unknown>): SessionRecord {
  return {
    id: String(row.id),
    project: String(row.project_id),
    ...(typeof row.comparison_id === "string" && {
      comparison: {
        id: row.comparison_id,
        agent: String(row.comparison_agent),
        model: String(row.comparison_model),
      },
    }),
    agent: String(row.agent),
    ...(typeof row.earlier_agents === "string" && {
      earlierAgents: JSON.parse(row.earlier_agents) as EarlierAgent[],
    }),
    parent: typeof row.parent_id === "string" ? row.parent_id : null,
    archiveGroup: typeof row.archive_group === "string" ? row.archive_group : null,
    ...(typeof row.schedule_id === "string" && { schedule: row.schedule_id }),
    ...(row.kept === 1 && { kept: true }),
    startedBy:
      typeof row.started_by === "string"
        ? row.started_by
        : typeof row.started_away === "string"
          ? row.started_away
          : null,
    ...(row.guided_away === 1 && { guidedFromAway: true }),
    ...(row.started_away_depth !== null && { awayDepth: Number(row.started_away_depth) }),
    title: String(row.title),
    state: String(row.state) as SessionState,
    created: Number(row.created),
    lastActivity: Number(row.last_activity),
    seq: Number(row.seq),
    pendingHandover: nullableNumber(row.pending_handover) ?? undefined,
    reference: typeof row.agent_reference === "string" ? row.agent_reference : undefined,
    ...(typeof row.copy_of === "string" && {
      copyOf: JSON.parse(row.copy_of) as SessionRecord["copyOf"],
    }),
    ...(typeof row.went_back === "string" && {
      wentBack: JSON.parse(row.went_back) as WentBack,
    }),
    mode: storedMode(row.mode),
    queueVersion: Number(row.queue_version),
    ...(row.fast === 1 && { fast: true }),
    ...(row.agent === "copilot" && typeof row.tier === "string" && { contextTier: row.tier }),
    ...(row.agent === "copilot" &&
      typeof row.agent_id === "string" && { copilotAgent: row.agent_id }),
    ...(row.ultracode === 1 && { ultracode: true }),
    model: typeof row.model === "string" ? row.model : null,
    thinkingLevel:
      typeof row.model === "string" && typeof row.thinking_level === "string"
        ? row.thinking_level
        : null,
    context:
      row.context_used === null || row.context_limit === null
        ? null
        : { used: Number(row.context_used), limit: Number(row.context_limit) },
    ...storedPlan(row.plan),
    titleByUser: Number(row.title_by_user) === 1,
    unread: storedUnread(row.unread_by, row.unread_seq),
    pinnedAt: nullableNumber(row.pinned_at),
    ...(row.never_auto_archive === 1 && { neverAutoArchive: true }),
    snoozedUntil: nullableNumber(row.snoozed_until),
    wokeAt: nullableNumber(row.woke_at) ?? undefined,
    limit:
      typeof row.last_limit === "string"
        ? (JSON.parse(row.last_limit) as SessionRecord["limit"])
        : undefined,
    continueAt: nullableNumber(row.continue_at),
    continueCount: Number(row.continue_count),
    archivedAt: nullableNumber(row.archived_at),
    ...pullSummaries(row),
    worktree:
      typeof row.worktree_id === "string"
        ? {
            id: row.worktree_id,
            branch: String(row.worktree_branch),
            ...(row.worktree_state === "removed" &&
              row.worktree_cleaned === 1 && { cleaned: true as const }),
            state: worktreeStateSchema.parse(String(row.worktree_state)),
            folder: String(row.worktree_folder),
            sessionFolder: String(row.worktree_session_folder),
            repository: String(row.worktree_repository),
            ...(typeof row.worktree_owner === "string" &&
              row.worktree_owner !== row.id && { owner: row.worktree_owner }),
          }
        : null,
  };
}

function storedWorktree(row: Record<string, unknown>): StoredWorktree {
  const state = String(row.state);
  return {
    id: String(row.id),
    project: String(row.project_id),
    session: typeof row.session_id === "string" ? row.session_id : null,
    repository: String(row.repository),
    folder: String(row.folder),
    sessionFolder: String(row.session_folder),
    branch: String(row.branch),
    base: JSON.parse(String(row.base)) as WorktreeBase,
    baseCommit: String(row.base_commit),
    state: state === "creating" ? state : worktreeStateSchema.parse(state),
    created: Number(row.created),
    removed: nullableNumber(row.removed),
    lastTurnEnd: nullableNumber(row.last_turn_end),
  };
}

function storedMode(value: unknown): PermissionMode {
  const mode = permissionModeSchema.safeParse(value);
  return mode.success ? mode.data : "ask";
}

function queuedEntry(row: Record<string, unknown>): QueuedEntry {
  const entry: QueuedEntry = {
    id: String(row.id),
    kind: String(row.kind) as QueueKind,
    at: Number(row.at),
  };
  if (typeof row.revision === "string") entry.revision = Number(row.revision);
  if (typeof row.watch_number === "string") entry.watch = row.watch_number;
  if (typeof row.job_id === "string") entry.job = row.job_id;
  if (typeof row.schedule_id === "string") entry.schedule = row.schedule_id;
  if (entry.schedule && typeof row.sender === "string" && row.ceiling === null) {
    entry.scheduledBy = row.sender;
  } else if (typeof row.sender === "string") {
    entry.origin = {
      session: row.sender,
      ceiling: storedMode(row.ceiling),
      hops: Number(row.hops),
    };
  }
  const forwarded = readForwarded(row.forwarded);
  if (forwarded) entry.forwarded = forwarded;
  if (row.passing !== null) entry.passing = true;
  if (row.fresh !== null) entry.fresh = true;
  return entry;
}

const boundedItem = `seq, length(CAST(body AS BLOB)) AS bytes,
  CASE WHEN length(CAST(body AS BLOB)) <= ${maxItemBytes} THEN body END AS body`;

function readItem(row: Record<string, unknown> | undefined) {
  if (typeof row?.body !== "string") return;
  const item = timelineItemSchema.safeParse(JSON.parse(row.body));
  if (item.success && item.data.seq === row.seq && !hidesMark(item.data)) return item.data;
}

export function archivedSessionCount(db: DatabaseSync): number {
  return Number(
    db.prepare("SELECT count(*) AS n FROM sessions WHERE archived_at IS NOT NULL").get()?.n,
  );
}

const ranCommand =
  "json_extract(body, '$.tool.kind') = 'command' AND json_extract(body, '$.status') <> 'declined'";
export const commandsRanQuery = `SELECT EXISTS (
  SELECT 1 FROM timeline_items WHERE session_id = ? AND seq < ? AND ${ranCommand}
) AS ran`;

export function prepareRetainUsageReference(db: DatabaseSync) {
  return db.prepare(`INSERT OR IGNORE INTO side_chat_copies (agent, agent_reference)
      SELECT agent, agent_reference FROM sessions s
      WHERE id = ? AND agent_reference IS NOT NULL
      AND EXISTS (SELECT 1 FROM usage WHERE session_id = s.id AND agent = s.agent)`);
}

export class SessionStore {
  readonly db: DatabaseSync;
  readonly links: LinkStore;
  #insertSession: StatementSync;
  #updateSession: StatementSync;
  #setWoken: StatementSync;
  #clearWoken: StatementSync;
  #retainUsageReference: StatementSync;
  #setReference: StatementSync;
  #setMode: StatementSync;
  #setModel: StatementSync;
  #setContext: StatementSync;
  #setPlan: StatementSync;
  #insertItem: StatementSync;
  #updateItem: StatementSync;
  #page: StatementSync;
  #edits: StatementSync;
  #commandsRan: StatementSync;
  #changed: StatementSync;
  #cutAt: StatementSync;
  #item: StatementSync;
  #itemKind: StatementSync;
  #queue: StatementSync;
  #queueTexts: StatementSync;
  #entryText: StatementSync;
  #insertEntry: StatementSync;
  #placeEntry: StatementSync;
  #deleteEntry: StatementSync;
  #bumpQueue: StatementSync;
  #session: StatementSync;
  #archived: StatementSync;
  #archivedFrom: StatementSync;
  #archivedAfter: StatementSync;
  #queueLength: StatementSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.links = new LinkStore(db);
    db.exec(`CREATE TABLE IF NOT EXISTS model_comparisons (
      batch TEXT NOT NULL, position INTEGER NOT NULL, fingerprint TEXT NOT NULL,
      agent TEXT NOT NULL, model TEXT NOT NULL, session TEXT UNIQUE, outcome TEXT,
      PRIMARY KEY(batch,position)
    ) STRICT`);
    // Nothing reads or writes it any more. It stays for an older version that opens this database.
    db.exec(`CREATE TABLE IF NOT EXISTS quick_replies (
      session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      message TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(session,message)
    ) STRICT, WITHOUT ROWID`);
    db.exec(`CREATE INDEX IF NOT EXISTS timeline_commands ON timeline_items (session_id, seq)
      WHERE ${ranCommand}`);
    db.exec(`CREATE TABLE IF NOT EXISTS session_copilot_options (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      tier TEXT,
      agent_id TEXT
    ) STRICT`);
    if (
      db.prepare("PRAGMA foreign_key_list(session_copilot_options)").get()?.on_delete ===
      "NO ACTION"
    )
      db.exec(`CREATE TRIGGER IF NOT EXISTS remove_copilot_options BEFORE DELETE ON sessions
        BEGIN DELETE FROM session_copilot_options WHERE session_id = OLD.id; END`);
    db.exec(`CREATE TABLE IF NOT EXISTS session_model_choices (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      fast INTEGER NOT NULL,
      ultracode INTEGER NOT NULL
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS session_wakes (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      at INTEGER NOT NULL
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS cli_model_choices (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      reference TEXT NOT NULL
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS delayed_queues (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS worktree_restore (
      worktree_id TEXT PRIMARY KEY REFERENCES worktrees(id) ON DELETE CASCADE,
      repository_id TEXT,
      tip TEXT,
      cleaned INTEGER NOT NULL DEFAULT 0
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS worktree_renames (
      worktree_id TEXT PRIMARY KEY REFERENCES worktrees(id) ON DELETE CASCADE,
      original TEXT NOT NULL
    ) STRICT`);
    this.#insertSession = db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq, mode, model, thinking_level, started_by, started_away, started_away_depth, parent_id, schedule_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.#updateSession = db.prepare(
      "UPDATE sessions SET state = ?, last_activity = ?, seq = ?, title = ?, title_by_user = ?, unread_by = ?, unread_seq = ?, pinned_at = ?, snoozed_until = ?, archived_at = ?, archive_group = ?, continue_at = ?, continue_count = ?, kept = ?, guided_away = ? WHERE id = ?",
    );
    this.#setWoken = db.prepare(`INSERT INTO session_wakes (session_id, at) VALUES (?, ?)
      ON CONFLICT (session_id) DO UPDATE SET at = excluded.at WHERE at <> excluded.at`);
    this.#clearWoken = db.prepare("DELETE FROM session_wakes WHERE session_id = ?");
    this.#session = db.prepare(
      `SELECT ${sessionAndWorktreeColumns} FROM ${sessionsAndWorktrees} WHERE s.id = ?`,
    );
    const archived = `SELECT ${sessionAndWorktreeColumns}, p.name AS project_name FROM ${sessionsAndWorktrees} JOIN projects p ON p.id = s.project_id WHERE s.archived_at IS NOT NULL`;
    const order = "ORDER BY s.archived_at DESC, s.id DESC LIMIT ?";
    this.#archived = db.prepare(`${archived} ${order}`);
    this.#archivedFrom = db.prepare(`${archived} AND (s.archived_at, s.id) < (?, ?) ${order}`);
    this.#archivedAfter = db.prepare(
      "SELECT 1 FROM sessions WHERE archived_at IS NOT NULL AND (archived_at, id) < (?, ?) LIMIT 1",
    );
    this.#queueLength = db.prepare("SELECT count(*) AS n FROM queue_entries WHERE session_id = ?");
    this.#retainUsageReference = prepareRetainUsageReference(db);
    this.#setReference = db.prepare(`UPDATE sessions SET agent_reference = :reference,
      usage_so_far = CASE WHEN agent = 'claudecode' AND agent_reference IS NULL
        AND copy_of IS NULL AND :reference IS NOT NULL THEN NULL ELSE usage_so_far END
      WHERE id = :sessionId`);
    this.#setMode = db.prepare("UPDATE sessions SET mode = ? WHERE id = ?");
    this.#setModel = db.prepare("UPDATE sessions SET model = ?, thinking_level = ? WHERE id = ?");
    this.#setPlan = db.prepare("UPDATE sessions SET plan = ? WHERE id = ?");
    this.#setContext = db.prepare(
      "UPDATE sessions SET context_used = ?, context_limit = ? WHERE id = ?",
    );
    this.#insertItem = db.prepare(
      "INSERT INTO timeline_items (session_id, seq, id, rev, open, body) VALUES (?, ?, ?, ?, ?, ?)",
    );
    this.#updateItem = db.prepare(
      "UPDATE timeline_items SET rev = ?, open = ?, body = ? WHERE session_id = ? AND seq = ?",
    );
    this.#page = db.prepare(
      "SELECT body, child_id FROM timeline_items WHERE session_id = ? AND seq < ? ORDER BY seq DESC",
    );
    this.#edits = db.prepare(
      "SELECT body FROM timeline_items WHERE session_id = ? AND seq < ? AND json_extract(body, '$.tool.kind') = 'edit' ORDER BY seq DESC",
    );
    this.#commandsRan = db.prepare(commandsRanQuery);
    this.#changed = db.prepare(
      "SELECT body, child_id FROM timeline_items WHERE session_id = ? AND rev > ? ORDER BY rev",
    );
    this.#cutAt = db.prepare("SELECT cut_at FROM sessions WHERE id = ?");
    this.#itemKind = db.prepare(
      "SELECT seq, json_extract(body, '$.kind') AS kind FROM timeline_items WHERE session_id = ? AND id = ?",
    );
    this.#item = db.prepare(
      "SELECT seq, id, rev, open, body FROM timeline_items WHERE session_id = ? AND id = ?",
    );
    const queueRows = `at, coalesce(sender, sender_away) AS sender, ceiling, hops, schedule_id, job_id, watch_number,
      (SELECT value FROM settings WHERE name = 'queue-revision:' || json_array(session_id,id)) AS revision,
      (SELECT value FROM settings WHERE name = 'queue-forwarded:' || json_array(session_id,id)) AS forwarded,
      (SELECT value FROM settings WHERE name = 'queue-passing:' || json_array(session_id,id)) AS passing,
      (SELECT value FROM settings WHERE name = 'queue-fresh:' || json_array(session_id,id)) AS fresh
      FROM queue_entries WHERE session_id = ? ORDER BY position`;
    this.#queue = db.prepare(`SELECT id, kind, ${queueRows}`);
    this.#queueTexts = db.prepare(`SELECT id, kind, text, ${queueRows}`);
    this.#entryText = db.prepare("SELECT text FROM queue_entries WHERE session_id = ? AND id = ?");
    this.#insertEntry = db.prepare(
      "INSERT INTO queue_entries (session_id, id, position, kind, text, at, sender, sender_away, ceiling, hops, schedule_id, job_id, watch_number) VALUES (?, ?, (SELECT coalesce(max(position), 0) + 1 FROM queue_entries WHERE session_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.#placeEntry = db.prepare(
      "UPDATE queue_entries SET position = ?, kind = ? WHERE session_id = ? AND id = ?",
    );
    this.#deleteEntry = db.prepare("DELETE FROM queue_entries WHERE session_id = ? AND id = ?");
    this.#bumpQueue = db.prepare(
      "UPDATE sessions SET queue_version = queue_version + 1 WHERE id = ?",
    );
  }

  /** The stored sessions that are not archived, in the order they started. */
  sessions(): SessionRecord[] {
    return this.db
      .prepare(
        `SELECT ${sessionAndWorktreeColumns} FROM ${sessionsAndWorktrees} WHERE s.archived_at IS NULL ORDER BY s.rowid`,
      )
      .all()
      .map(sessionRecord);
  }

  sessionsWithOpenSubagents(): SessionRecord[] {
    return this.db
      .prepare(
        `SELECT ${sessionAndWorktreeColumns} FROM ${sessionsAndWorktrees}
       WHERE s.id IN (SELECT session_id FROM timeline_items WHERE open = 1 AND json_extract(body, '$.kind') = 'subagent')`,
      )
      .all()
      .map(sessionRecord);
  }

  /** The stored sessions whose turn a server stop or crash cut. */
  interrupted(): SessionRecord[] {
    return this.db
      .prepare(
        `SELECT ${sessionAndWorktreeColumns} FROM ${sessionsAndWorktrees} WHERE s.state IN ('working', 'needs-you') ORDER BY s.rowid`,
      )
      .all()
      .map(sessionRecord);
  }

  session(id: string): SessionRecord | undefined {
    const row = this.#session.get(id);
    return row === undefined ? undefined : sessionRecord(row);
  }

  children(parent: string, before?: { at: number; id: string }) {
    const order = "ORDER BY created DESC, id DESC LIMIT ?";
    const select = "SELECT id, created FROM sessions WHERE parent_id = ?";
    const rows = before
      ? this.db
          .prepare(`${select} AND (created, id) < (?, ?) ${order}`)
          .all(parent, before.at, before.id, maxArchivedPageSessions)
      : this.db.prepare(`${select} ${order}`).all(parent, maxArchivedPageSessions);
    return rows.map((row) => ({ at: Number(row.created), id: String(row.id) }));
  }

  *worktreeUsers(owner: string): Generator<string> {
    const copies = this.db
      .prepare(`SELECT o.id FROM sessions s JOIN sessions o ON o.worktree_id = s.worktree_id
        WHERE s.id = ?1 AND o.id <> ?1`)
      .all(owner)
      .map(({ id }) => String(id));
    for (const id of [owner, ...copies]) {
      yield id;
      yield* this.descendants(id, true);
    }
  }

  /** The sessions above a mode that a session of another computer started, or any of them. */
  startedAway(starter: string | undefined, above: PermissionMode): string[] {
    const allowed = permissionModes.slice(0, permissionModes.indexOf(above) + 1);
    return this.db
      .prepare(
        `SELECT id FROM sessions WHERE started_away IS NOT NULL AND started_away = coalesce(?, started_away)
          AND mode NOT IN (SELECT value FROM json_each(?))`,
      )
      .all(starter ?? null, JSON.stringify(allowed))
      .map(({ id }) => String(id));
  }

  *descendants(parent: string, inheritedOnly = false): Generator<string> {
    let before;
    for (;;) {
      const children = this.children(parent, before);
      for (const child of children) {
        if (inheritedOnly && this.session(child.id)?.worktree) continue;
        yield child.id;
        yield* this.descendants(child.id, inheritedOnly);
      }
      if (children.length < maxArchivedPageSessions) return;
      before = children.at(-1);
    }
  }

  archivedCount(): number {
    return archivedSessionCount(this.db);
  }

  queuedCount(): number {
    return Number(this.db.prepare("SELECT count(*) AS n FROM queue_entries").get()?.n);
  }

  queueLength(sessionId: string): number {
    return Number(this.#queueLength.get(sessionId)?.n);
  }

  /**
   * The archived sessions after a place, newest archived first, then by id descending, one row at
   * a time, at most `limit` of them.
   */
  *archived(
    after: { at: number; id: string } | undefined,
    limit: number,
  ): Generator<ArchivedRow, void, undefined> {
    const rows =
      after === undefined
        ? this.#archived.iterate(limit)
        : this.#archivedFrom.iterate(after.at, after.id, limit);
    for (const row of rows) {
      const record = sessionRecord(row);
      yield {
        record: { ...record, archivedAt: Number(row.archived_at) },
        projectName: String(row.project_name),
      };
    }
  }

  /** Whether an archived session comes after a place in that order. */
  archivedAfter(place: { at: number; id: string }): boolean {
    return this.#archivedAfter.get(place.at, place.id) !== undefined;
  }

  /** The ids of the sessions whose snooze ends at or before `now`. */
  snoozesDue(now: number): string[] {
    return this.db
      .prepare(
        "SELECT id FROM sessions WHERE snoozed_until <= ? AND snoozed_until != ? ORDER BY snoozed_until",
      )
      .all(now, untilWoken)
      .map((row) => String(row.id));
  }

  /** The earliest time a snooze ends, if any snooze has a timer. */
  nextSnooze(): number | undefined {
    const value = this.db
      .prepare("SELECT min(snoozed_until) AS at FROM sessions WHERE snoozed_until != ?")
      .get(untilWoken)?.at;
    return value === null || value === undefined ? undefined : Number(value);
  }

  insertSession(session: SessionRecord): void {
    const isAway = !!session.startedBy && !!readAwaySession(session.startedBy);
    this.#insertSession.run(
      session.id,
      session.project,
      session.agent,
      session.title,
      session.state,
      session.created,
      session.lastActivity,
      session.seq,
      session.mode,
      session.model,
      session.thinkingLevel,
      isAway ? null : (session.startedBy ?? null),
      isAway ? session.startedBy! : null,
      session.awayDepth ?? null,
      session.parent ?? null,
      session.schedule ?? null,
    );
    this.#saveCopilot(session);
    if (session.fast || session.ultracode) this.#setChoices(session.id, session);
  }

  hasForgeItem(session: string): boolean {
    return !!this.db
      .prepare("SELECT 1 FROM session_forge_items WHERE session_id = ? LIMIT 1")
      .get(session);
  }

  setForgeItem(
    session: string,
    item: { kind: "issue" | "pullRequest"; number: number; source?: PullSource },
    created: number,
  ): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO session_forge_items (session_id, kind, number, created) VALUES (?, ?, ?, ?)",
      )
      .run(session, item.kind, item.number, created);
    if (item.source)
      this.db
        .prepare("INSERT OR REPLACE INTO session_pull_sources(session_id,source) VALUES (?,?)")
        .run(session, JSON.stringify(item.source));
  }

  updateSession(session: SessionRecord): void {
    const { unread } = session;
    this.#updateSession.run(
      session.state,
      session.lastActivity,
      session.seq,
      session.title,
      session.titleByUser ? 1 : 0,
      unread?.by ?? null,
      unread?.seq ?? null,
      session.pinnedAt,
      session.snoozedUntil,
      session.archivedAt,
      session.archiveGroup ?? null,
      session.continueAt,
      session.continueCount,
      Number(session.kept ?? false),
      Number(session.guidedFromAway ?? false),
      session.id,
    );
    if (session.wokeAt === undefined) this.#clearWoken.run(session.id);
    else this.#setWoken.run(session.id, session.wokeAt);
  }

  insertWorktree(worktree: StoredWorktree, repositoryId?: string | null): void {
    this.db
      .prepare(
        `INSERT INTO worktrees (${worktreeColumns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        worktree.id,
        worktree.project,
        worktree.session,
        worktree.repository,
        worktree.folder,
        worktree.sessionFolder,
        worktree.branch,
        JSON.stringify(worktree.base),
        worktree.baseCommit,
        worktree.state,
        worktree.created,
        worktree.removed,
        worktree.lastTurnEnd,
      );
    if (repositoryId)
      this.db
        .prepare("INSERT INTO worktree_restore (worktree_id,repository_id) VALUES (?,?)")
        .run(worktree.id, repositoryId);
  }

  rememberTip(id: string, tip: string): void {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tip)) return;
    this.db
      .prepare(`INSERT INTO worktree_restore (worktree_id,tip) VALUES (?,?)
      ON CONFLICT(worktree_id) DO UPDATE SET tip = excluded.tip`)
      .run(id, tip);
  }

  worktreeRecovery(id: string) {
    const row = this.db
      .prepare("SELECT tip,repository_id FROM worktree_restore WHERE worktree_id=?")
      .get(id);
    return {
      tip: typeof row?.tip === "string" ? row.tip : undefined,
      repositoryId: typeof row?.repository_id === "string" ? row.repository_id : undefined,
    };
  }

  endWorktreeTurn(record: SessionRecord, time: number): void {
    const owner =
      !record.worktree && record.parent ? this.session(folderOwner(this.db, record.id)) : record;
    if (owner?.worktree)
      this.db
        .prepare("UPDATE worktrees SET last_turn_end = ? WHERE id = ? AND session_id = ?")
        .run(time, owner.worktree.id, owner.worktree.owner ?? owner.id);
  }

  deleteWorktree(id: string): void {
    this.db.prepare("DELETE FROM worktrees WHERE id = ?").run(id);
  }

  attachWorktree(sessionId: string, worktreeId: string): void {
    this.#clearRename(worktreeId);
    const tree = this.worktree(worktreeId);
    if (tree) this.rememberTip(worktreeId, tree.baseCommit);
    this.db
      .prepare("UPDATE sessions SET worktree_id = ?, checkout = NULL WHERE id = ?")
      .run(worktreeId, sessionId);
    this.db
      .prepare("UPDATE worktrees SET state = 'ready', session_id = ? WHERE id = ?")
      .run(sessionId, worktreeId);
  }

  delayQueue(id: string) {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO delayed_queues SELECT session_id FROM queue_entries WHERE session_id=? AND kind='follow-up' LIMIT 1",
      )
      .run(id);
  }

  #clearEmptyDelay(id: string) {
    this.db
      .prepare(
        "DELETE FROM delayed_queues WHERE session_id=? AND NOT EXISTS (SELECT 1 FROM queue_entries WHERE session_id=? AND kind='follow-up')",
      )
      .run(id, id);
  }

  clearDelay(id: string) {
    return this.db.prepare("DELETE FROM delayed_queues WHERE session_id=?").run(id).changes !== 0;
  }

  isDelayed(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM delayed_queues WHERE session_id=?").get(id);
  }

  /** The sessions that wait for a usage limit to go on by themselves. */
  continuing(): Set<string> {
    return new Set(
      this.db
        .prepare("SELECT id FROM sessions WHERE continue_at IS NOT NULL")
        .all()
        .map((row) => String(row.id)),
    );
  }

  delayedQueues() {
    return this.db
      .prepare("SELECT session_id FROM delayed_queues")
      .all()
      .map((row) => String(row.session_id));
  }

  pendingRename(id: string) {
    const row = this.db
      .prepare("SELECT original FROM worktree_renames WHERE worktree_id=?")
      .get(id);
    return {
      original: row && String(row.original),
      resolve: (branch: string) =>
        inDurableTransaction(this.db, () => {
          this.#updateBranch(id, branch);
          this.#clearRename(id);
        }),
    };
  }

  #clearRename(id: string) {
    this.db.prepare("DELETE FROM worktree_renames WHERE worktree_id=?").run(id);
  }

  setWorktreeBranch(id: string, branch: string): void {
    this.db
      .prepare("INSERT OR IGNORE INTO worktree_renames SELECT id,branch FROM worktrees WHERE id=?")
      .run(id);
    this.#updateBranch(id, branch);
  }

  #updateBranch(id: string, branch: string) {
    this.db.prepare("UPDATE worktrees SET branch = ? WHERE id = ?").run(branch, id);
    this.db.prepare("UPDATE sessions SET checkout = NULL WHERE worktree_id = ?").run(id);
  }

  setWorktreeState(
    id: string,
    state: WorktreeState,
    removed: number | null,
    cleaned = false,
  ): void {
    this.db
      .prepare(`INSERT INTO worktree_restore (worktree_id,cleaned) VALUES (?,?)
      ON CONFLICT(worktree_id) DO UPDATE SET cleaned = excluded.cleaned`)
      .run(id, Number(cleaned));
    this.db
      .prepare("UPDATE worktrees SET state = ?, removed = ? WHERE id = ?")
      .run(state, removed, id);
  }

  worktree(id: string): StoredWorktree | undefined {
    const row = this.db.prepare(`SELECT ${worktreeColumns} FROM worktrees WHERE id = ?`).get(id);
    return row === undefined ? undefined : storedWorktree(row);
  }

  detachedWorktree(id: string): StoredWorktree | undefined {
    const row = this.db
      .prepare(`SELECT ${worktreeColumns} FROM worktrees
      WHERE id = ?1 AND session_id IS NULL AND state IN ('ready', 'missing')
      AND NOT EXISTS (SELECT 1 FROM sessions WHERE worktree_id = ?1)`)
      .get(id);
    return row && storedWorktree(row);
  }

  listWorktrees(project: string, before?: { at: number; id: string }) {
    return this.db
      .prepare(`SELECT w.id, w.session_id AS session, coalesce(s.title, 'Deleted session') AS title, w.branch, w.state, w.folder, w.created
      FROM worktrees w LEFT JOIN sessions s ON s.id=w.session_id
      WHERE w.project_id=? AND (w.session_id IS NOT NULL OR w.state IN ('ready', 'missing'))
      AND (w.created,w.id)<(?,?) ORDER BY w.created DESC,w.id DESC LIMIT 21`)
      .all(project, before?.at ?? Number.MAX_SAFE_INTEGER, before?.id ?? "~") as {
      id: string;
      session: string | null;
      title: string;
      branch: string;
      state: string;
      folder: string;
      created: number;
    }[];
  }

  /** The worktree records in any of the states, oldest first. */
  worktreesIn(states: readonly StoredWorktree["state"][]): StoredWorktree[] {
    return this.db
      .prepare(
        `SELECT ${worktreeColumns} FROM worktrees WHERE state IN (${states.map(() => "?").join(", ")}) ORDER BY rowid`,
      )
      .all(...states)
      .map(storedWorktree);
  }

  setReference(sessionId: string, reference: string | undefined): void {
    this.#retainUsageReference.run(sessionId);
    this.#setReference.run({ reference: reference ?? null, sessionId });
  }

  setMode(sessionId: string, mode: PermissionMode): void {
    this.#setMode.run(mode, sessionId);
  }

  #saveCopilot(record: Pick<SessionRecord, "id" | "agent" | "contextTier" | "copilotAgent">) {
    if (record.agent !== "copilot") return;
    this.db
      .prepare(
        "INSERT INTO session_copilot_options(session_id,tier,agent_id) VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET tier=excluded.tier,agent_id=excluded.agent_id",
      )
      .run(record.id, record.contextTier ?? null, record.copilotAgent ?? null);
  }
  #setChoices(id: string, { fast, ultracode }: Pick<SessionRecord, "fast" | "ultracode">) {
    if (!fast && !ultracode) {
      this.db.prepare("DELETE FROM session_model_choices WHERE session_id = ?").run(id);
      return;
    }
    this.db
      .prepare(
        "INSERT OR REPLACE INTO session_model_choices (session_id, fast, ultracode) VALUES (?, ?, ?)",
      )
      .run(id, Number(!!fast), Number(!!ultracode));
  }

  inheritModel(id: string, reference: string) {
    this.db.prepare("INSERT INTO cli_model_choices VALUES (?, ?)").run(id, reference);
  }

  inheritedModel(id: string, reference: string) {
    return !!this.db
      .prepare("SELECT 1 FROM cli_model_choices WHERE session_id = ? AND reference = ?")
      .get(id, reference);
  }

  setModel(record: SessionRecord, inherited = false): void {
    if (!inherited)
      this.db.prepare("DELETE FROM cli_model_choices WHERE session_id = ?").run(record.id);
    this.#setModel.run(record.model, record.thinkingLevel, record.id);
    this.#saveCopilot(record);
    this.#setChoices(record.id, record);
  }

  setPlan(sessionId: string, plan: readonly PlanStep[]): void {
    this.#setPlan.run(JSON.stringify(plan), sessionId);
  }

  setContext(sessionId: string, context: SessionContext | null): void {
    this.#setContext.run(context?.used ?? null, context?.limit ?? null, sessionId);
  }

  insertItem(sessionId: string, item: StoredItem): void {
    this.#insertItem.run(sessionId, item.seq, item.id, item.rev, item.open ? 1 : 0, item.body);
  }

  updateItem(sessionId: string, item: StoredItem): void {
    this.#updateItem.run(item.rev, item.open ? 1 : 0, item.body, sessionId, item.seq);
  }

  queue(sessionId: string): QueuedEntry[] {
    return this.#queue.all(sessionId).map(queuedEntry);
  }

  queueWithTexts(sessionId: string): (QueuedEntry & { text: string })[] {
    return this.#queueTexts.all(sessionId).map((row) => ({
      ...queuedEntry(row),
      text: String(row.text),
    }));
  }

  entryText(sessionId: string, id: string): string | undefined {
    const text = this.#entryText.get(sessionId, id)?.text;
    return typeof text === "string" ? text : undefined;
  }

  setSteerPending(sessionId: string, id: string, pending: boolean) {
    this.db
      .prepare(
        "UPDATE queue_entries SET kind = ? WHERE session_id = ? AND id = ? AND kind IN ('steer', 'pending')",
      )
      .run(pending ? "pending" : "steer", sessionId, id);
  }

  #addEntry(sessionId: string, entry: QueuedEntry & { text: string }): void {
    const sender = entry.origin?.session ?? entry.scheduledBy ?? null;
    const isAway = sender !== null && readAwaySession(sender) !== undefined;
    this.#insertEntry.run(
      sessionId,
      entry.id,
      sessionId,
      entry.kind,
      entry.text,
      entry.at,
      sender !== null && !isAway ? sender : null,
      isAway ? sender : null,
      entry.origin?.ceiling ?? null,
      entry.origin?.hops ?? null,
      entry.schedule ?? null,
      entry.job ?? null,
      entry.watch ?? null,
    );
    if (entry.forwarded)
      this.#mark(queueForwardedKey(sessionId, entry.id), JSON.stringify(entry.forwarded));
    if (entry.passing) this.#mark(queuePassingKey(sessionId, entry.id), "true");
    if (entry.fresh) this.#mark(queueFreshKey(sessionId, entry.id), "true");
  }

  #mark(name: string, value: string) {
    this.db.prepare("INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)").run(name, value);
  }

  #unmark(name: string): boolean {
    return this.db.prepare("DELETE FROM settings WHERE name = ?").run(name).changes !== 0;
  }

  saveQueueLinks(session: string, id: string, links: QuoteLink[]) {
    this.db
      .prepare("INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)")
      .run(queueLinksKey(session, id), JSON.stringify(links));
  }

  queueLinks(session: string, id: string) {
    const value = this.db
      .prepare("SELECT value FROM settings WHERE name = ?")
      .get(queueLinksKey(session, id))?.value;
    return typeof value === "string" ? quoteLinksSchema.parse(JSON.parse(value)) : undefined;
  }

  #takeQueueLinks(session: string, id: string) {
    const value = this.db
      .prepare("DELETE FROM settings WHERE name = ? RETURNING value")
      .get(queueLinksKey(session, id))?.value;
    return typeof value === "string" ? quoteLinksSchema.parse(JSON.parse(value)) : undefined;
  }

  /** Adds an entry at the end of a session's queue, and grows its queue version. */
  appendEntry(sessionId: string, entry: QueuedEntry & { text: string }): void {
    this.#addEntry(sessionId, entry);
    this.#bumpQueue.run(sessionId);
  }

  /** Adds an entry, gives all their places in `order`, and grows the queue version. */
  restoreEntry(
    sessionId: string,
    entry: QueuedEntry & { text: string },
    order: readonly string[],
  ): void {
    this.#addEntry(sessionId, entry);
    if (entry.revision) this.#saveRevision(sessionId, entry.id, entry.revision);
    this.orderEntries(sessionId, order);
  }

  #saveRevision(session: string, id: string, revision: number) {
    this.db
      .prepare("INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)")
      .run(queueRevisionKey(session, id), String(revision));
  }

  /** Replaces the text of an entry in its place, as the person's own, and grows its queue version. */
  editEntry(
    sessionId: string,
    id: string,
    text: string,
    revision: number,
    quotes?: QuoteLink[],
  ): void {
    this.#saveRevision(sessionId, id, revision);
    this.#unmark(queueFreshKey(sessionId, id));
    const links = this.#takeQueueLinks(sessionId, id);
    const kept = links ? editedQuotes(this.entryText(sessionId, id), links, text, quotes) : quotes;
    if (kept?.length) this.saveQueueLinks(sessionId, id, kept);
    if (this.#unmark(queueForwardedKey(sessionId, id)))
      this.db
        .prepare(
          "UPDATE queue_entries SET sender = NULL, ceiling = NULL, hops = NULL WHERE session_id = ? AND id = ?",
        )
        .run(sessionId, id);
    this.db
      .prepare(
        "UPDATE queue_entries SET text = ?, sender = CASE WHEN ceiling IS NOT NULL THEN sender END, schedule_id = NULL, job_id = NULL, watch_number = NULL WHERE session_id = ? AND id = ?",
      )
      .run(text, sessionId, id);
    this.#bumpQueue.run(sessionId);
  }

  /** Gives the entries their places in the order given, and grows the queue version. */
  orderEntries(sessionId: string, ids: readonly string[]): void {
    const place = this.db.prepare(
      "UPDATE queue_entries SET position = ? WHERE session_id = ? AND id = ?",
    );
    ids.forEach((id, index) => place.run(index + 1, sessionId, id));
    this.#bumpQueue.run(sessionId);
  }

  /** Makes a waiting entry a steer of the person, and grows its queue version. */
  steerEntry(sessionId: string, id: string): void {
    this.#unmark(queueFreshKey(sessionId, id));
    this.db
      .prepare(
        "UPDATE queue_entries SET kind = 'steer', sender = CASE WHEN schedule_id IS NOT NULL THEN sender END, sender_away = NULL, ceiling = NULL, hops = NULL WHERE session_id = ? AND id = ?",
      )
      .run(sessionId, id);
    this.#bumpQueue.run(sessionId);
  }

  /** Lets a steer that no agent has yet wait for the end of the turn, and grows the queue version. */
  steerWaits(sessionId: string, id: string): void {
    this.db
      .prepare(
        "UPDATE queue_entries SET kind = 'follow-up' WHERE session_id = ? AND id = ? AND kind = 'steer'",
      )
      .run(sessionId, id);
    this.#bumpQueue.run(sessionId);
  }

  holdEntry(sessionId: string, id: string): void {
    this.db
      .prepare("UPDATE queue_entries SET kind = 'held' WHERE session_id = ? AND id = ?")
      .run(sessionId, id);
    this.#clearEmptyDelay(sessionId);
    this.#bumpQueue.run(sessionId);
  }

  /** Removes an entry from a session's queue, and grows its queue version. */
  removeEntry(sessionId: string, id: string) {
    this.#deleteEntry.run(sessionId, id);
    this.#clearEmptyDelay(sessionId);
    this.#unmark(queueRevisionKey(sessionId, id));
    this.#unmark(queueForwardedKey(sessionId, id));
    this.#unmark(queuePassingKey(sessionId, id));
    this.#unmark(queueFreshKey(sessionId, id));
    this.#bumpQueue.run(sessionId);
    return this.#takeQueueLinks(sessionId, id);
  }

  /**
   * Returns steers to the front as follow-ups, holding those still awaiting a receipt, in the order
   * they were sent, and grows its queue version. It returns their ids, and changes nothing when
   * there are none. Those that were only for the turn that ended are removed.
   */
  steersToFront(sessionId: string): string[] {
    for (const { id, passing } of this.queue(sessionId))
      if (passing) this.removeEntry(sessionId, id);
    const queue = this.queue(sessionId);
    const steering = (entry: QueuedEntry) => entry.kind === "steer" || entry.kind === "pending";
    const steers = queue.filter(steering);
    if (steers.length === 0) return [];
    const order = [...steers, ...queue.filter((entry) => !steering(entry))];
    order.forEach((entry, index) => {
      const kind =
        entry.kind === "steer" ? "follow-up" : entry.kind === "pending" ? "held" : entry.kind;
      this.#placeEntry.run(index + 1, kind, sessionId, entry.id);
    });
    this.#bumpQueue.run(sessionId);
    return steers.map((entry) => entry.id);
  }

  lastAgentMessage(sessionId: string): { seq: number; text: string } | null {
    const statement = this.db.prepare(`
      SELECT seq, json_extract(body, '$.author') AS author, json_extract(body, '$.text') AS text
      ${agentMessages} ORDER BY seq DESC`);
    return lastVisibleMessage(statement, sessionId);
  }

  /** The `seq` of the last message of the agent that has text, or 0 without one. */
  lastSaidSeq(sessionId: string): number {
    return lastVisibleMessage(this.db.prepare(lastAnswerQuery), sessionId)?.seq ?? 0;
  }

  saveReport(id: string, parent: string, notice: string) {
    this.db
      .prepare("INSERT INTO pending_subagent_reports (id, parent_id, notice) VALUES (?, ?, ?)")
      .run(id, parent, notice);
  }

  pendingReports() {
    return this.db
      .prepare("SELECT id, parent_id, notice FROM pending_subagent_reports ORDER BY rowid")
      .all()
      .map((row) => ({
        id: String(row.id),
        parent: String(row.parent_id),
        notice: String(row.notice),
      }));
  }

  finishReport(id?: string) {
    if (id !== undefined)
      this.db.prepare("DELETE FROM pending_subagent_reports WHERE id = ?").run(id);
  }

  linkRun(session: string, item: string, child: string) {
    this.db
      .prepare("UPDATE timeline_items SET child_id = ? WHERE session_id = ? AND id = ?")
      .run(child, session, item);
  }

  runChild(session: string, item: string) {
    const child = this.db
      .prepare("SELECT child_id FROM timeline_items WHERE session_id = ? AND id = ?")
      .get(session, item)?.child_id;
    return typeof child === "string" ? child : undefined;
  }

  quoteLinks(session: string, text: string, links?: QuoteLink[]) {
    return quoteLinks(this.#itemKind, session, text, links);
  }

  replacementQuotes(session: string, item: string, text: string, added?: QuoteLink[]) {
    const before = readItem(this.#item.get(session, item));
    return before?.kind === "user" ? editedQuotes(before.text, before.quotes, text, added) : added;
  }

  itemKind(sessionId: string, id: string): string | undefined {
    const kind = this.#itemKind.get(sessionId, id)?.kind;
    return typeof kind === "string" ? kind : undefined;
  }

  item(sessionId: string, id: string): StoredItem | undefined {
    const row = this.#item.get(sessionId, id);
    if (row === undefined) return undefined;
    return {
      seq: Number(row.seq),
      id: String(row.id),
      rev: Number(row.rev),
      open: Number(row.open) === 1,
      body: String(row.body),
    };
  }

  readyBuilds(session: string, app: string): string[] {
    return this.db
      .prepare(`SELECT id FROM timeline_items WHERE session_id = ?
        AND json_extract(body, '$.kind') = 'build' AND json_extract(body, '$.app') = ?
        AND json_extract(body, '$.state') = 'ready'`)
      .all(session, app)
      .map((row) => String(row.id));
  }

  buildSessions(id: string): string[] {
    return this.db
      .prepare(`SELECT i.session_id FROM sessions s CROSS JOIN timeline_items i
        ON i.session_id = s.id AND i.id = ?
        WHERE json_extract(i.body, '$.build') = ? AND json_extract(i.body, '$.state') = 'ready'`)
      .all(id, id)
      .map((row) => String(row.session_id));
  }

  hasLeftBuild(id: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM left_items WHERE id = ?
        AND json_extract(body, '$.build') = ? AND json_extract(body, '$.state') = 'ready'`)
        .get(id, id) !== undefined
    );
  }

  leftProof(session: string, id: string) {
    const row = this.db
      .prepare("SELECT body FROM left_items WHERE session_id=? AND id=?")
      .get(session, id);
    return row && proofItemSchema.safeParse(JSON.parse(String(row.body))).data;
  }

  restoreLeftProof(session: string, id: string): void {
    this.db
      .prepare(
        "UPDATE left_items SET body=json_set(body,'$.state','ready') WHERE session_id=? AND id=?",
      )
      .run(session, id);
  }

  switchAgent(
    session: string,
    {
      agent,
      earlierAgents,
      model,
      thinkingLevel,
      fast,
      ultracode,
      contextTier,
      copilotAgent,
      pendingHandover,
      mode,
      seq,
    }: Pick<
      SessionRecord,
      | "agent"
      | "earlierAgents"
      | "model"
      | "thinkingLevel"
      | "fast"
      | "ultracode"
      | "contextTier"
      | "copilotAgent"
      | "pendingHandover"
      | "mode"
      | "seq"
    >,
  ) {
    this.#retainUsageReference.run(session);
    this.#setChoices(session, { fast, ultracode });
    this.#saveCopilot({ id: session, agent, contextTier, copilotAgent });
    this.db
      .prepare(`UPDATE sessions SET agent = ?, earlier_agents = ?, mode = ?, pending_handover = ?, seq = ?,
      agent_reference = NULL, model = ?, thinking_level = ?, context_used = NULL,
      context_limit = NULL, plan = NULL, usage_so_far = NULL, continue_at = NULL, continue_count = 0, copy_of = NULL
      WHERE id = ?`)
      .run(
        agent,
        JSON.stringify(earlierAgents),
        mode,
        pendingHandover ?? null,
        seq,
        model,
        thinkingLevel,
        session,
      );
  }

  consumeHandover(session: string, seq: number) {
    this.db
      .prepare("UPDATE sessions SET pending_handover = NULL WHERE id = ? AND pending_handover = ?")
      .run(session, seq);
  }

  awaitingFirstMessage(session: string) {
    return this.#lastBeginning(session) === "agent-switch";
  }

  hasMessages(session: string) {
    return this.#lastBeginning(session) !== undefined;
  }

  #lastBeginning(session: string) {
    return this.db
      .prepare(`SELECT json_extract(body, '$.kind') AS kind FROM timeline_items
        WHERE session_id = ? AND json_extract(body, '$.kind') IN ('user', 'agent-switch')
        ORDER BY seq DESC LIMIT 1`)
      .get(session)?.kind;
  }

  handover(session: string, seq: number, agent: string) {
    const item = readItem(
      this.db
        .prepare(`SELECT ${boundedItem} FROM timeline_items WHERE session_id = ? AND seq = ?`)
        .get(session, seq),
    );
    if (item?.kind === "agent-switch" && item.to.id === agent && item.rev === seq)
      return item.handover;
  }

  /** The messages of these `seq` that are still in the conversation, oldest first. */
  messagesAt(session: string, seqs: readonly number[]) {
    return this.db
      .prepare(`SELECT ${boundedItem} FROM timeline_items
        WHERE session_id = ? AND seq IN (SELECT value FROM json_each(?)) ORDER BY seq`)
      .all(session, JSON.stringify(seqs))
      .flatMap((row) => {
        const item = readItem(row);
        return item?.kind === "user" ? [item] : [];
      });
  }

  #firstUser(session: string) {
    return this.db
      .prepare(`SELECT ${boundedItem} FROM timeline_items
      WHERE session_id = ? AND json_extract(body, '$.kind') = 'user'
      ORDER BY seq LIMIT 1`)
      .get(session);
  }

  firstMessage(session: string) {
    const item = readItem(this.#firstUser(session));
    if (item?.kind === "user") return item;
  }

  *recentItems(session: string) {
    const rows = this.db
      .prepare(`SELECT ${boundedItem} FROM timeline_items
      WHERE session_id = ? ORDER BY seq DESC LIMIT 10000`)
      .iterate(session);
    let bytes = 0;
    for (const row of rows) {
      bytes += Number(row.bytes);
      if (bytes > maxPageBytes) break;
      yield { seq: Number(row.seq), item: readItem(row) };
    }
  }

  countBefore(session: string, before: number, reserved: number | undefined) {
    const row = this.db
      .prepare(`SELECT count(*) AS n, min(seq) AS first FROM timeline_items
      WHERE session_id = ? AND seq < ? AND seq IS NOT ?`)
      .get(session, before, reserved ?? null);
    return { count: Number(row?.n), first: nullableNumber(row?.first) };
  }

  firstRequest(session: string): string {
    const row = this.#firstUser(session);
    if (typeof row?.body !== "string") return "";
    const item: unknown = JSON.parse(row.body);
    return item && typeof item === "object" && "text" in item && typeof item.text === "string"
      ? item.text
      : "";
  }

  /** The items of a session that are still streaming, running or open. */
  openItems(sessionId: string): StoredItem[] {
    return this.db
      .prepare(
        "SELECT seq, id, rev, body FROM timeline_items WHERE session_id = ? AND open = 1 ORDER BY seq",
      )
      .all(sessionId)
      .map((row) => ({
        seq: Number(row.seq),
        id: String(row.id),
        rev: Number(row.rev),
        open: true,
        body: String(row.body),
      }));
  }

  /**
   * Every item whose latest version is above `rev`, in `rev` order: at most 500, and at most 8 MiB
   * of encoded items. When there are more, it returns undefined, having read no more than one row
   * past the limit.
   */
  changedSince(sessionId: string, rev: number): string[] | undefined {
    if (rev < Number(this.#cutAt.get(sessionId)?.cut_at)) return undefined;
    return catchUp(this.#changed.iterate(sessionId, rev));
  }

  /**
   * The newest items whose `seq` is below `before`, oldest first: at most 50, and at most 8 MiB of
   * encoded items, but always one when there is any. Rows are read one at a time, newest first,
   * so that no more than the page is held.
   */
  page(sessionId: string, before = Number.MAX_SAFE_INTEGER): StoredPage {
    return pageOf(this.#page.iterate(sessionId, before));
  }

  /** As `page`, of the edits alone, at most 200. */
  edits(sessionId: string, before = Number.MAX_SAFE_INTEGER): StoredPage {
    return pageOf(this.#edits.iterate(sessionId, before), maxEditsPageItems);
  }

  /** Whether a command that was not declined is placed below `before`. */
  commandsRan(sessionId: string, before = Number.MAX_SAFE_INTEGER): boolean {
    return this.#commandsRan.get(sessionId, before)?.ran === 1;
  }
}

function queueRevisionKey(session: string, id: string) {
  return "queue-revision:" + JSON.stringify([session, id]);
}

function queueForwardedKey(session: string, id: string) {
  return "queue-forwarded:" + JSON.stringify([session, id]);
}

function queuePassingKey(session: string, id: string) {
  return "queue-passing:" + JSON.stringify([session, id]);
}

function queueFreshKey(session: string, id: string) {
  return "queue-fresh:" + JSON.stringify([session, id]);
}

function queueLinksKey(session: string, id: string) {
  return "queue-quotes:" + JSON.stringify([session, id]);
}

export function quoteLinks(
  itemKind: StatementSync,
  session: string,
  text: string,
  links?: QuoteLink[],
) {
  let after = 0;
  const kept = links?.filter(({ item, seq, start, end }) => {
    if (
      start < after ||
      end <= start ||
      end > text.length ||
      (start && text.slice(start - 2, start) !== "\n\n") ||
      (end !== text.length && text.slice(end, end + 2) !== "\n\n") ||
      !text
        .slice(start, end)
        .split("\n")
        .every((line) => line.startsWith("> "))
    )
      return false;
    after = end;
    const row = itemKind.get(session, item);
    return row?.kind === "agent" && row.seq === seq;
  });
  return kept?.length ? kept : undefined;
}

function quoteStarts(text: string, from = 0) {
  const starts = new Map<string, number[]>();
  for (const block of text.slice(from).split("\n\n")) {
    if (block.startsWith("> ")) {
      const positions = starts.get(block);
      if (positions) positions.push(from);
      else starts.set(block, [from]);
    }
    from += block.length + 2;
  }
  return starts;
}

function editedQuotes(
  previous: string | undefined,
  links: QuoteLink[] | undefined,
  text: string,
  added: QuoteLink[] = [],
) {
  if (!previous || !links?.length) return added;
  const offset = added.length ? added[added.length - 1]!.end + 2 : 0;
  const before = quoteStarts(previous);
  const after = quoteStarts(text, offset);
  const result = [...added];
  for (const link of links) {
    if (result.length === maxQuoteLinks) break;
    const words = previous.slice(link.start, link.end);
    const old = before.get(words);
    const next = after.get(words);
    if (!old || !next || old.length !== next.length) continue;
    const start = next[old.indexOf(link.start)];
    if (start !== undefined) result.push({ ...link, start, end: start + words.length });
  }
  return result.sort((a, b) => a.start - b.start);
}
