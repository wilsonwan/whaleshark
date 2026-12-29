import type { DatabaseSync } from "node:sqlite";
import {
  maxMessageLength,
  maxNoticeLength,
  type SessionBackground,
  type SessionState,
} from "@whaleshark/protocol";
import { isCompactCommand } from "./claude-code-mapping.ts";
import { cutString } from "./item-size.ts";
import type { SentWords } from "./missions/named.ts";
import { markedText, type MessageMarks } from "./missions/passed-on.ts";
import type { Reporter } from "./report-words.ts";

/**
 * How long the server runs before it lets sessions go on, so that a new version that is taken back
 * and a server that crashes at its start begin no turn.
 */
export const goOnAfterMs = 15_000;

/** How long after that a session may still wait, for its worktree, before it no longer goes on. */
export const goOnWithinMs = 60_000;

/**
 * How long what ended stays written down. A stop of the computer or of the service ends the agents
 * at the same moment as the server, which may hear of it before its own signal.
 */
export const forgetAfterMs = 3_000;

const mostNamed = 5;
const longestName = 80;

/** Something of an agent that a restart cut off. `session` is there for one that is a session. */
export interface CutWork {
  kind: string;
  text: string;
  session?: string;
}

const kindNames: Partial<Record<string, string>> = {
  subagent: "the subagent ",
  session: "the session ",
  command: "the command ",
};

/**
 * What became of the turn that ran last: a restart cut it off, and the agent goes on with it by
 * itself or is only told with the next message, or the person was stopping it.
 */
export type CutTurn = "goes-on" | "told" | "stopping";

/** What a restart cut off in a session. */
export interface CutOff {
  works: readonly CutWork[];
  turn?: Exclude<CutTurn, "stopping">;
  /** The agent waited for an answer of the person. */
  asked?: boolean;
  /** The agent has nothing of the turn, so it gets the same message once more. */
  again?: boolean;
  /** The person restarted the agent, and Whaleshark itself ran on. */
  byPerson?: true;
}

/** What was cut off, with the message that the agent may not have. */
export type LeftOff = CutOff & { message?: CutMessage };

export const restartedNotice = "The coordinator was restarted and goes on.";

const turnWords = {
  "goes-on": "Look at what is already done before you repeat anything, then go on.",
  told: "Look at what is already done before you repeat anything.",
};

const askedWords =
  "What you had asked the person ended without an answer: nothing was allowed or refused. Ask again if you still need it.";

function lines(
  { works, turn, asked, again, byPerson }: CutOff,
  detail: (work: CutWork) => string,
): string {
  if (again && !byPerson)
    return "Whaleshark restarted before the agent began, so it gets the last message again.";
  const background = works.length ? workLines(works, !turn, detail) : "";
  const start = byPerson ? "The person restarted you" : "Whaleshark restarted";
  const inTurn = turn && `${start} in the middle of the last turn. ${turnWords[turn]}`;
  return [inTurn, turn && asked && askedWords, background].filter(Boolean).join("\n\n");
}

function workLines(
  works: readonly CutWork[],
  alone: boolean,
  detail: (work: CutWork) => string,
): string {
  const [only] = works;
  const name = (work: CutWork) =>
    `${kindNames[work.kind] ?? ""}“${cutString(work.text, longestName)}”${detail(work)}`;
  const start = alone
    ? "Whaleshark restarted, and what still ran in the background ended:"
    : "What ran in the background ended too:";
  if (works.length === 1 && only)
    return `${start} ${name(only)}. Start it again if you still need it.`;
  const named = works.slice(0, mostNamed).map((work) => `- ${name(work)}`);
  if (works.length > mostNamed) named.push(`- ${works.length - mostNamed} more`);
  return `${start}\n\n${named.join("\n")}\n\nStart them again if you still need them.`;
}

/** What the conversation shows. */
export const cutOffNotice = (cut: CutOff) =>
  cut.byPerson
    ? restartedNotice
    : cutString(
        lines(cut, () => ""),
        maxNoticeLength,
      );

const byAgent = new Set<string | undefined>(["agent", "thinking", "tool", "subagent"]);

function agentRequest(item: CutItem) {
  return item.kind === "request" && item.details?.kind !== "trust";
}

interface CutItem extends MessageMarks {
  seq?: number;
  details?: { kind?: string };
  kind?: string;
  text?: string;
  startsTurn?: boolean;
  outcome?: string;
  stoppedBy?: string;
  from?: object;
  automatic?: string;
  news?: object;
  attachments?: readonly { id: string }[];
}

type Recovery =
  | { resting: SessionState }
  | ({ seq: number } & ({ accepted: true } | { prefix: CutMessage }));

export interface CutMessage {
  seq?: number;
  combined?: true;
  text: string;
  attachments: string[];
}

/**
 * What the last turn of `items` was in the middle of. `message` is what began it, unless the agent
 * did something with it, also when a restart gave it again. `asideOf` gives what the agent reads
 * before a message that the person wrote.
 */
export function lastTurn(
  items: readonly CutItem[],
  recovery?: Recovery,
  asideOf: (message: SentWords) => string | undefined = () => undefined,
): { asked: boolean; message?: CutMessage } {
  const start = items.findLastIndex(({ kind, startsTurn }) => kind === "user" || startsTurn);
  const asked = items
    .slice(Math.max(start, 0))
    .some((item) => agentRequest(item) && item.outcome === "cancelled");
  const from = items.findLastIndex(({ kind }) => kind === "user");
  const message = items[from];
  const isAnswered = items
    .slice(from)
    .some(
      (item) =>
        byAgent.has(item.kind) ||
        agentRequest(item) ||
        (item.kind === "turn-end" &&
          item.outcome !== "interrupted" &&
          item.stoppedBy !== "restart"),
    );
  if (!message || isAnswered) return { asked };
  const attachments = message.attachments?.map(({ id }) => id) ?? [];
  const words = message.text ?? "";
  const { forwarded, names } = message;
  const isPersons = !message.from && !message.automatic && !message.news;
  const aside = isPersons || forwarded ? asideOf({ text: words, names, forwarded }) : undefined;
  const marked = markedText(message, words, aside);
  const text = isPersons && !forwarded && aside !== undefined ? aside + "\n\n" + marked : marked;
  if (recovery && "seq" in recovery && recovery.seq === message.seq) {
    if ("accepted" in recovery) return { asked };
    const { prefix } = recovery;
    return {
      asked,
      message: {
        seq: message.seq,
        combined: true,
        text: prefix.text + "\n\n" + text,
        attachments: [...prefix.attachments, ...attachments],
      },
    };
  }
  return { asked, message: { seq: message.seq, text, attachments } };
}

const lostWords = "The last turn began with this message, which may not have reached you:";

/**
 * What the agent is told. A coordinator restarted by the person gets the whole missing message.
 * When recovering after a server restart, leave space for `beside` characters more in a message.
 */
export function cutOffPrompt(cut: CutOff, message?: string, beside = 0): string {
  const told = `[From Whaleshark, not written by the person] ${lines(cut, ({ kind, session }) =>
    session === undefined
      ? ""
      : ` (${session}, read what it did with ${kind === "session" ? "session_read" : "subagent_read"})`,
  )}`;
  if (!message) return told;
  const head = `${told}\n\n${lostWords}\n\n`;
  if (cut.byPerson) return head + message;
  const space = maxMessageLength - beside - head.length - 2;
  return space > 0 ? head + cutString(message, space) : told;
}

export const compactAgainNotice =
  "Whaleshark restarted before the conversation was compacted, so it is compacted again.";

/** A compaction that a person asked for, which waits to be done again or is being done. */
interface CompactAgain {
  lastActivity: number;
  /** The message that asked for it, when it was not `sessions.compact`. */
  words?: string;
  /** While it is being done, a `seq` of the session that comes before the end of that turn. */
  turn?: number;
  /** It is being done again because the server had crashed. */
  afterCrash?: true;
  /** Who ended it: the person, or the server because it was told to stop. */
  stop?: "person" | "server";
}

const wentOnValue = { afterCrash: 1, stopped: 2, compacting: 3 };

/** Keeps what runs in the background of each session, for the start after a restart. */
export class CutOffStore {
  #db: DatabaseSync;
  /** What the last run of the server left, until its agent was told. */
  #left = new Map<string, CutWork[]>();
  /** What was written down of what runs now. */
  #running = new Map<string, CutWork[]>();
  #turns = new Map<string, CutTurn>();
  #instead = new Map<string, string>();
  #compacting = new Set<string>();
  #again = new Map<string, CompactAgain>();
  /** The sessions whose last turn was begun because the server had crashed. */
  #wentOn = new Set<string>();
  /** The sessions that were cut off by a stop that the server was told to make. */
  #stopped = new Set<string>();

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS later_denials (
      setting TEXT NOT NULL REFERENCES settings(name) ON DELETE CASCADE,
      instruction TEXT NOT NULL
    ) STRICT`);
  }

  saveRecovery(session: string, recovery: Recovery): void {
    this.#db
      .prepare("INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)")
      .run("turn-recovery:" + session, JSON.stringify(recovery));
  }

  recovery(session: string): Recovery | undefined {
    const value = this.#db
      .prepare("SELECT value FROM settings WHERE name = ?")
      .get("turn-recovery:" + session)?.value;
    return typeof value === "string" ? (JSON.parse(value) as Recovery) : undefined;
  }

  clearRecovery(session: string): void {
    this.#db.prepare("DELETE FROM settings WHERE name = ?").run("turn-recovery:" + session);
  }

  /**
   * The `seq` of each message that the person sent to a coordinator and that no agent is known to
   * have, once several went together. They go before the next message.
   */
  missed(session: string): number[] {
    const value = this.#db
      .prepare("SELECT value FROM settings WHERE name = ?")
      .get("missed-messages:" + session)?.value;
    return typeof value === "string" ? (JSON.parse(value) as number[]) : [];
  }

  saveMissed(session: string, messages: readonly number[]): void {
    this.#db
      .prepare("INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)")
      .run("missed-messages:" + session, JSON.stringify(messages));
  }

  clearMissed(session: string): void {
    this.#db.prepare("DELETE FROM settings WHERE name = ?").run("missed-messages:" + session);
  }

  /** Reads what the last run of the server left. */
  load(): void {
    for (const row of this.#db
      .prepare("SELECT name, value FROM settings WHERE name GLOB 'instead:*'")
      .all())
      this.#instead.set(String(row.name).slice("instead:".length), String(row.value));
    const rows = this.#db
      .prepare("SELECT session_id, works, went_on, turn FROM background_work")
      .all();
    for (const row of rows) {
      const id = String(row.session_id);
      const works = JSON.parse(String(row.works)) as CutWork[];
      if (works.length) this.#left.set(id, works);
      if (row.went_on === wentOnValue.afterCrash) this.#wentOn.add(id);
      if (row.went_on === wentOnValue.stopped) this.#stopped.add(id);
      if (row.went_on === wentOnValue.compacting) this.#compacting.add(id);
      if (row.turn !== null) this.#turns.set(id, String(row.turn) as CutTurn);
    }
    this.#loadAgain();
  }

  #loadAgain(): void {
    const rows = this.#db
      .prepare("SELECT name, value FROM settings WHERE name GLOB 'compact-again:*'")
      .all();
    for (const row of rows) {
      const id = String(row.name).slice("compact-again:".length);
      const again = JSON.parse(String(row.value)) as CompactAgain;
      this.#again.set(id, again);
      const counts = this.#compacting.has(id) ? this.#isRunning(id, again) : this.#waits(id, again);
      if (!counts) this.forgetCompaction(id);
    }
  }

  #isRunning(session: string, { turn }: CompactAgain): boolean {
    if (turn === undefined) return false;
    const ended = this.#db
      .prepare(
        `SELECT 1 FROM timeline_items WHERE session_id = ? AND seq > ?
         AND json_extract(body, '$.kind') = 'turn-end' LIMIT 1`,
      )
      .get(session, turn);
    return ended === undefined;
  }

  #waits(session: string, { lastActivity, afterCrash, stop }: CompactAgain): boolean {
    const row = this.#db
      .prepare("SELECT state, last_activity FROM sessions WHERE id = ?")
      .get(session);
    return (
      row?.state === "stopped" &&
      row.last_activity === lastActivity &&
      !afterCrash &&
      stop !== "person"
    );
  }

  #saveAgain(session: string, again: CompactAgain): void {
    this.#again.set(session, again);
    this.#db
      .prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)")
      .run("compact-again:" + session, JSON.stringify(again));
  }

  /** Notes who ended the compaction that runs. */
  #endsBy(session: string, stop: "person" | "server"): void {
    const row = this.#db
      .prepare("SELECT seq, last_activity FROM sessions WHERE id = ?")
      .get(session)!;
    const before = this.#again.get(session);
    this.#saveAgain(session, {
      lastActivity: Number(row.last_activity),
      words: before?.words,
      turn: Number(row.seq),
      stop: before?.stop === "person" ? "person" : stop,
    });
  }

  /** The compaction that is to be done again, with the message that asked for it. */
  compactsAgain(session: string): { words?: string } | undefined {
    const again = this.#again.get(session);
    return again && { words: again.words };
  }

  get compactions(): string[] {
    return [...this.#again.keys()];
  }

  forgetCompaction(session: string): void {
    if (this.#again.delete(session))
      this.#db.prepare("DELETE FROM settings WHERE name = ?").run("compact-again:" + session);
  }

  /** The person or a pause stops the session, so that its compaction is not done again. */
  stopCompaction(session: string): void {
    if (this.#compacting.has(session)) this.#endsBy(session, "person");
    else this.forgetCompaction(session);
  }

  /**
   * Notes that a compaction which the restart cut off is to be done again, if it may be. `isManual`
   * says that an item of one was open. Gives whether the turn was a compaction that a person asked
   * for.
   */
  recoverCompaction(
    { id, lastActivity, reference }: { id: string; lastActivity: number; reference?: string },
    { isManual, stopping }: { isManual: boolean; stopping: boolean },
  ): boolean {
    const before = this.#again.get(id);
    const isTurn = this.endCompaction(id);
    if (!isTurn && !isManual) return false;
    const words = isTurn ? before?.words : this.#compactMessage(id);
    const isUsedUp = isTurn ? before?.afterCrash : this.#wentOn.has(id);
    const isStopped = isTurn ? before?.stop === "server" : this.#stopped.has(id);
    if (
      (isTurn || words !== undefined) &&
      reference !== undefined &&
      !stopping &&
      !isUsedUp &&
      before?.stop !== "person"
    )
      this.#saveAgain(id, { lastActivity, words, ...(isStopped && { stop: "server" }) });
    return true;
  }

  /** The newest message of the session, if it asks to compact and has nothing attached. */
  #compactMessage(session: string): string | undefined {
    const row = this.#db
      .prepare(
        `SELECT body FROM timeline_items WHERE session_id = ?
         AND json_extract(body, '$.kind') = 'user' ORDER BY seq DESC LIMIT 1`,
      )
      .get(session);
    if (!row) return undefined;
    const { text = "", attachments } = JSON.parse(String(row.body)) as CutItem;
    return isCompactCommand(text) && !attachments?.length ? text : undefined;
  }

  /**
   * Notes for `sessions` that the server stops because it was told to. Only a crash uses up the one
   * time that a session goes on by itself.
   */
  stops(sessions: Iterable<string>): void {
    for (const session of sessions) {
      this.#wentOn.delete(session);
      this.#stopped.add(session);
      if (this.#compacting.has(session)) this.#endsBy(session, "server");
      this.#write(session);
    }
  }

  deferInstead(session: string, text: string): void {
    if (this.#instead.has(session)) {
      this.#db
        .prepare("INSERT INTO later_denials (setting,instruction) VALUES (?,?)")
        .run("instead:" + session, text);
      return;
    }
    this.#db
      .prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)")
      .run("instead:" + session, text);
    this.#instead.set(session, text);
  }

  instead(session: string): string | undefined {
    return this.#instead.get(session);
  }

  consumeInstead(session: string): void {
    const name = "instead:" + session;
    const next = this.#db
      .prepare(`DELETE FROM later_denials WHERE rowid =
      (SELECT min(rowid) FROM later_denials WHERE setting = ?) RETURNING instruction`)
      .get(name);
    if (!next) return this.clearInstead(session);
    const text = String(next.instruction);
    this.#db.prepare("UPDATE settings SET value = ? WHERE name = ?").run(text, name);
    this.#instead.set(session, text);
  }

  clearInstead(session: string): void {
    if (this.#instead.delete(session))
      this.#db.prepare("DELETE FROM settings WHERE name = ?").run("instead:" + session);
  }

  get sessions(): string[] {
    const kept = [this.#left, this.#turns, this.#instead, this.#again];
    return [...new Set(kept.flatMap((sessions) => [...sessions.keys()]))];
  }

  /** Whether something of the session would be cut off now, or was before and is not told yet. */
  running(session: string): boolean {
    return this.#running.has(session);
  }

  has(session: string): boolean {
    return this.#left.has(session) || this.#turns.has(session) || this.#running.has(session);
  }

  left(session: string): CutOff | undefined {
    const works = this.#left.get(session) ?? [];
    const turn = this.#turns.get(session);
    if (turn === undefined || turn === "stopping") return works.length ? { works } : undefined;
    return { works, turn };
  }

  isStopping(session: string): boolean {
    return this.#turns.get(session) === "stopping";
  }

  finishStop(session: string): void {
    if (this.#left.has(session) || this.#running.has(session)) return;
    this.clearStopping(session);
  }

  clearStopping(session: string): void {
    if (!this.isStopping(session)) return;
    this.#turns.delete(session);
    this.#write(session);
  }

  setTurn(session: string, turn: CutTurn): void {
    this.#turns.set(session, turn);
    this.#write(session);
  }

  endCompaction(session: string): boolean {
    this.forgetCompaction(session);
    if (!this.#compacting.delete(session)) return false;
    this.#write(session);
    return true;
  }

  recoverStop(session: string): void {
    this.forgetCompaction(session);
    this.clearInstead(session);
    const hadWork = this.#left.delete(session);
    if (this.#turns.get(session) === "goes-on") this.setTurn(session, "told");
    else if (hadWork) this.#write(session);
  }

  /** The agent is not to go on by itself any more, only to be told. */
  staysCut(session: string): void {
    if (this.#turns.get(session) === "goes-on") this.setTurn(session, "told");
  }

  /** Whether the session's last turn was one that began after a crash, so that another does not. */
  wentOn(session: string): boolean {
    return this.#wentOn.has(session);
  }

  /** Adds a subagent that is a session of its own, or a started session, to what the last run left. */
  addChild(parent: string, child: string, title: string, kind: Reporter = "subagent"): void {
    const works = this.#left.get(parent) ?? [];
    this.#left.set(parent, [...works, { kind, text: title, session: child }]);
    this.#write(parent);
  }

  save(session: string, running: readonly Pick<SessionBackground, "kind" | "text">[]): void {
    const works = running.map(({ kind, text }) => ({ kind, text }));
    if (JSON.stringify(works) === JSON.stringify(this.#running.get(session) ?? [])) return;
    if (works.length) this.#running.set(session, works);
    else this.#running.delete(session);
    this.#write(session);
  }

  /**
   * Notes a turn that begins. `told` says that it tells the agent what was left. `compact` is there
   * for a turn that compacts, with the `lastActivity` that the session gets.
   */
  turnBegins(
    session: string,
    {
      goesOn,
      told,
      compact,
    }: { goesOn: boolean; told: boolean; compact?: { lastActivity: number } },
  ): void {
    const again = this.#again.get(session);
    const turn = this.#turns.get(session);
    const afterCrash = goesOn && !this.#stopped.has(session) && again?.stop !== "server";
    const isNoted = !this.#stopped.delete(session) && this.#wentOn.has(session) === afterCrash;
    if (compact && goesOn) this.#repeats(session, compact.lastActivity, afterCrash);
    else this.forgetCompaction(session);
    if (compact) this.#compacting.add(session);
    else if (!told && !turn && isNoted) return;
    if (told) this.#left.delete(session);
    if (told || turn === "stopping") this.#turns.delete(session);
    else if (turn) this.#turns.set(session, "told");
    if (afterCrash) this.#wentOn.add(session);
    else this.#wentOn.delete(session);
    this.#write(session);
  }

  #repeats(session: string, lastActivity: number, afterCrash: boolean): void {
    const row = this.#db.prepare("SELECT seq FROM sessions WHERE id = ?").get(session)!;
    this.#saveAgain(session, {
      lastActivity,
      words: this.#again.get(session)?.words,
      turn: Number(row.seq),
      ...(afterCrash && { afterCrash }),
    });
  }

  #write(session: string): void {
    const works = [...(this.#left.get(session) ?? []), ...(this.#running.get(session) ?? [])];
    const wentOn = this.#compacting.has(session)
      ? wentOnValue.compacting
      : this.#stopped.has(session)
        ? wentOnValue.stopped
        : this.#wentOn.has(session)
          ? wentOnValue.afterCrash
          : 0;
    const turn = this.#turns.get(session) ?? null;
    if (!works.length && !wentOn && turn === null) {
      this.#db.prepare("DELETE FROM background_work WHERE session_id = ?").run(session);
      return;
    }
    this.#db
      .prepare(
        `INSERT INTO background_work (session_id, works, went_on, turn) VALUES (?, ?, ?, ?)
         ON CONFLICT (session_id) DO UPDATE SET works = excluded.works, went_on = excluded.went_on,
         turn = excluded.turn`,
      )
      .run(session, JSON.stringify(works), wentOn, turn);
  }
}
