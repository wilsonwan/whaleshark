import { displayTitle } from "./title";
import type {
  AgentVariable,
  FolderMark,
  SavedCommand,
  RepositoryDefaults,
  SessionSearch,
  LinksSummary,
  NewSessionAgent,
  NoCommit,
  GitAutoPullStatus,
  ProjectGitText,
  SessionBackground,
  SessionEntity,
  PullRequestSummary,
  SessionHold,
  SessionLine,
  Terminal,
  WorktreeState,
} from "@whaleshark/protocol";
import type { ProjectTrust } from "../permissions";
import type { RequestSummary } from "../requests/model";

/*
  Times are milliseconds since the epoch.
*/

/** A project whose folder was just made, and why that has no first commit when it has none. */
export interface MadeProject {
  project: Project;
  noCommit?: NoCommit;
}

export interface Project {
  machine: string;
  id: string;
  name: string;
  path: string;
  withoutFolder?: true;
  archived?: true;
  folderMissing?: boolean;
  /** Null when the source does not say, as from an older server. */
  trust: ProjectTrust | null;
  /** The environment variables its sessions start with. Absent when there are none. */
  env?: readonly AgentVariable[];
  /** The same for the same project on other computers. Absent for one that is with no other. */
  sharedKey?: string;
  /** The address of its Git repository, without secrets. */
  address?: string;
  /** True when the person keeps apart those with this key. */
  apart?: true;
  /** The agent and model chosen for its new sessions. Absent while the computer's settings count. */
  startAgent?: NewSessionAgent;
  /** The permission mode chosen for its new sessions, for this computer alone. */
  startMode?: string;
  agentOverrides?: Record<string, boolean>;
  commands?: SavedCommand[];
  repositoryDefaults?: RepositoryDefaults;
  /** How its commits and pull requests are written. Absent while the computer's settings count. */
  gitText?: ProjectGitText;
  gitAutoPull?: boolean;
  gitAutoPullStatus?: GitAutoPullStatus;
  agentBrowserAccess?: boolean;
  titleInstructions?: string;
  /** The picture chosen as its icon, by its path, or empty for its letter. */
  icon?: string;
  folderMark?: FolderMark;
}

export {
  requestKinds,
  requestLabels,
  type RequestKind,
  type RequestSummary,
  type SummaryKind,
} from "../requests/model";

export interface QueueSummary {
  count: number;
  version: number;
}

export interface PlanStep {
  text: string;
  state: "todo" | "doing" | "done";
}

/** How full the agent's context is, in tokens. `used` may pass `limit`. */
export interface ContextFigure {
  used: number;
  limit: number;
}

export const sessionStates = ["needs-you", "error", "working", "done", "stopped", "idle"] as const;
export type SessionState = (typeof sessionStates)[number];

interface SessionFields {
  comparison?: { id: string; agent: string; model: string };
  moveProposal?: SessionEntity["data"]["moveProposal"];
  move?: SessionEntity["data"]["move"];
  machine: string;
  id: string;
  parent?: string | null;
  limitWait?: SessionEntity["data"]["limitWait"];
  /** The automation whose run started it, also after that was deleted. */
  schedule?: string;
  /** The same, for as long as that automation exists. */
  automation?: string;
  /** The person put it in the list, though a run of an automation started it. */
  kept?: true;
  webhook?: string;
  /** The mission it belongs to, and the part it works on. Its coordinator has no part. */
  mission?: { id: string; part?: string };
  startedBy?: string | null;
  /** The computer of `startedBy` when that is another one. */
  startedOn?: string;
  /** The id of its project. */
  project: string;
  /** The id of its agent. */
  agent: string;
  /** The agent's name from the agents list, or its id while the list has no name for it. */
  agentName: string;
  /** The agent list explicitly gave the id as this agent's name. */
  namedById?: true;
  /** Its permission mode: an open string. Null when the source does not say. */
  mode: string | null;
  /** Empty while the session has no title yet. */
  title: string;
  unread: boolean;
  unreadRevision?: number;
  pinnedAt: number | null;
  neverAutoArchive?: boolean;
  snoozedUntil: number | null;
  archivedAt: number | null;
  /** When its snooze last ended by the clock. Absent otherwise, and from older servers. */
  wokeAt?: number;
  created: number;
  /** When the user last sent it a message, a turn last ended, or it was created. */
  lastActivity: number;
  /** When its turn started, moved on by the time it waited. Absent while none works, and from older servers. */
  workingSince?: number;
  /** Empty, at version 0, when the source does not say. */
  queue: QueueSummary;
  /** The chosen model's id, or null for the agent's default. */
  model: string | null;
  /** The chosen thinking level's id, or null for the model's default. */
  thinkingLevel: string | null;
  contextTier?: string | null;
  copilotAgent?: string | null;
  ultracode?: boolean;
  fast?: boolean;
  piStatus?: readonly string[];
  /** Null until the agent reports it, and when the source does not say. */
  context: ContextFigure | null;
  /** The agent's latest plan. Absent while it has reported none, and from older servers. */
  plan?: readonly PlanStep[];
  /** The prompt the agent predicts the user sends next. Absent while there is none. */
  suggestion?: string;
  /** The conversation went back to an earlier message, which can still be undone. */
  wentBack?: { files: boolean };
  hold: SessionHold | null;
  /** What its agent runs beside the conversation, and what ended last. Absent while there is none. */
  background?: readonly SessionBackground[];
  terminals?: readonly Terminal[];
  hasRunningSubagents?: boolean;
  unconfirmedCommands?: boolean;
  /** What it does, asks or said last. Absent while there is nothing to say, and from older servers. */
  line?: SessionLine;
  /** The agents that ran it before, the latest first. Absent while there are none. */
  earlierAgents?: readonly { id: string; name: string }[];
  worktree: { branch: string; state: WorktreeState; cleaned?: true } | null;
  pullRequest: PullRequestSummary | null;
  /** Absent when its server keeps only one pull request for a session. */
  links?: LinksSummary;
  search?: SessionSearch;
}

export type Session = SessionFields &
  (
    | { state: "needs-you"; request: RequestSummary }
    | { state: Exclude<SessionState, "needs-you">; request?: never }
  );

export function folderOwner(session: Session, sessions: readonly Session[] = []) {
  let owner = session;
  // The server follows up to eight parent links, stopping at the first worktree.
  for (let depth = 0; depth < 8 && !owner.worktree && owner.parent; depth++) {
    const parent = sessions.find(
      (row) => row.id === owner.parent && row.machine === session.machine,
    );
    if (!parent) break;
    owner = parent;
  }
  return owner;
}

export type Placement = "needs-you" | "archived" | "snoozed" | "pinned" | "sessions";

/** Where a session is shown in the sidebar. The first rule that applies wins. */
export function placement(session: Session, now: number): Placement {
  if (session.state === "needs-you") return "needs-you";
  if (session.archivedAt !== null) return "archived";
  if (session.snoozedUntil !== null && session.snoozedUntil > now) return "snoozed";
  if (session.pinnedAt !== null) return "pinned";
  return "sessions";
}

/** The lists of the sidebar. Pinned sessions are in `sessions`, first. */
export type Section = "needs-you" | "sessions" | "snoozed" | "archived";

export function sectionOf(session: Session, now: number): Section {
  const place = placement(session, now);
  return place === "pinned" ? "sessions" : place;
}

export interface Arranged {
  "needs-you": Session[];
  sessions: Session[];
  snoozed: Session[];
  archived: Session[];
}

const byId = (a: Session, b: Session) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function requestTime(session: Session) {
  return session.state === "needs-you" ? session.request.at : 0;
}

/** Its snooze ended and it was not opened since. */
export const isBack = ({ unread, wokeAt, lastActivity }: Session) =>
  unread && wokeAt !== undefined && wokeAt >= lastActivity;

/** The time it is sorted by where the order is by activity: a snooze that ended counts too. */
export const movedAt = ({ lastActivity, wokeAt }: Session) => Math.max(lastActivity, wokeAt ?? 0);

const backAt = (session: Session) => (isBack(session) ? session.wokeAt! : 0);

const byBack = (a: Session, b: Session) => backAt(b) - backAt(a);

export const orders: Record<Section, (a: Session, b: Session) => number> = {
  "needs-you": (a, b) => requestTime(a) - requestTime(b) || byId(a, b),
  sessions: (a, b) => {
    const pinned = (b.pinnedAt ?? -Infinity) - (a.pinnedAt ?? -Infinity);
    if (a.pinnedAt !== null && b.pinnedAt !== null) return pinned || byId(a, b);
    if (a.pinnedAt !== null) return -1;
    if (b.pinnedAt !== null) return 1;
    return byBack(a, b) || movedAt(b) - movedAt(a) || byId(a, b);
  },
  snoozed: (a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || byId(a, b),
  archived: (a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0) || byId(b, a),
};

export type SortBy = "active" | "newest" | "name";

const sorts: Record<SortBy, (a: Session, b: Session) => number> = {
  active: orders.sessions,
  newest: (a, b) => b.created - a.created,
  name: (a, b) =>
    displayTitle(a.title).localeCompare(displayTitle(b.title), undefined, { numeric: true }),
};

/**
  Pinned sessions come first, in their own order, then those back from a snooze, the latest first,
  however the rest is sorted.
*/
export function sessionOrder(sort: SortBy) {
  return (a: Session, b: Session) =>
    a.pinnedAt === null && b.pinnedAt === null
      ? byBack(a, b) || sorts[sort](a, b) || orders.sessions(a, b)
      : orders.sessions(a, b);
}

export function arrange(sessions: readonly Session[], now: number): Arranged {
  const arranged: Arranged = { "needs-you": [], sessions: [], snoozed: [], archived: [] };
  for (const session of sessions) arranged[sectionOf(session, now)].push(session);
  for (const section of Object.keys(arranged) as Section[]) arranged[section].sort(orders[section]);
  return arranged;
}

/** By last activity or the end of a snooze, newest first. */
export function byLastActivity(sessions: readonly Session[]): Session[] {
  return [...sessions].sort((a, b) => movedAt(b) - movedAt(a) || byId(a, b));
}

export function moving({ move }: Session) {
  return !!move && move.step !== "failed" && move.step !== "done";
}
