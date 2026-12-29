import type { DatabaseSync } from "node:sqlite";
import {
  maxMessageLength,
  maxNoticeLength,
  type Forwarded,
  type NamedThreads,
  type SessionBackground,
  type SessionState,
} from "@whaleshark/protocol";
import { cutString } from "./item-size.ts";
import type { SentWords } from "./missions/named.ts";
import { passedOnText } from "./missions/passed-on.ts";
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
}

const turnWords = {
  "goes-on":
    "Whaleshark restarted in the middle of the last turn. Look at what is already done before you repeat anything, then go on.",
  told: "Whaleshark restarted in the middle of the last turn. Look at what is already done before you repeat anything.",
};

const askedWords =
  "What you had asked the person ended without an answer: nothing was allowed or refused. Ask again if you still need it.";

function lines({ works, turn, asked, again }: CutOff, detail: (work: CutWork) => string): string {
  if (again)
    return "Whaleshark restarted before the agent began, so it gets the last message again.";
  const background = works.length ? workLines(works, !turn, detail) : "";
  return [turn && turnWords[turn], turn && asked && askedWords, background]
    .filter(Boolean)
    .join("\n\n");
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
  cutString(
    lines(cut, () => ""),
    maxNoticeLength,
  );

const byAgent = new Set<string | undefined>(["agent", "thinking", "tool", "subagent"]);

function agentRequest(item: CutItem) {
  return item.kind === "request" && item.details?.kind !== "trust";
}

interface CutItem {
  seq?: number;
  details?: { kind?: string };
  kind?: string;
  text?: string;
  startsTurn?: boolean;
  outcome?: string;
  forwarded?: Forwarded;
  names?: NamedThreads;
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
        (item.kind === "turn-end" && item.outcome !== "interrupted"),
    );
  if (!message || isAnswered) return { asked };
  const attachments = message.attachments?.map(({ id }) => id) ?? [];
  const words = message.text ?? "";
  const { forwarded, names } = message;
  const isPersons = !message.from && !message.automatic && !message.news;
  const aside = isPersons || forwarded ? asideOf({ text: words, names, forwarded }) : undefined;
  const text = forwarded
    ? passedOnText(forwarded, words, aside)
    : [aside, words].filter((part) => part !== undefined).join("\n\n");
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
 * What the agent is told. `message` is one that it may not have received, cut so that the whole
 * leaves space for `beside` characters more in a message.
 */
export function cutOffPrompt(cut: CutOff, message?: string, beside = 0): string {
  const told = `[From Whaleshark, not written by the person] ${lines(cut, ({ kind, session }) =>
    session === undefined
      ? ""
      : ` (${session}, read what it did with ${kind === "session" ? "session_read" : "subagent_read"})`,
  )}`;
  if (!message) return told;
  const head = `${told}\n\n${lostWords}\n\n`;
  const space = maxMessageLength - beside - head.length - 2;
  return space > 0 ? head + cutString(message, space) : told;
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
  }

  /**
   * Notes for `sessions` that the server stops because it was told to. Only a crash uses up the one
   * time that a session goes on by itself.
   */
  stops(sessions: Iterable<string>): void {
    for (const session of sessions) {
      this.#wentOn.delete(session);
      this.#stopped.add(session);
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
    return [...new Set([...this.#left.keys(), ...this.#turns.keys(), ...this.#instead.keys()])];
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
    if (!this.isStopping(session) || this.#left.has(session) || this.#running.has(session)) return;
    this.#turns.delete(session);
    this.#write(session);
  }

  setTurn(session: string, turn: CutTurn): void {
    this.#turns.set(session, turn);
    this.#write(session);
  }

  endCompaction(session: string): boolean {
    if (!this.#compacting.delete(session)) return false;
    this.#write(session);
    return true;
  }

  recoverStop(session: string): void {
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

  /** Notes a turn that begins. `told` says that it tells the agent what was left. */
  turnBegins(
    session: string,
    { goesOn, told, compact }: { goesOn: boolean; told: boolean; compact: boolean },
  ): void {
    const turn = this.#turns.get(session);
    const afterCrash = goesOn && !this.#stopped.has(session);
    const isNoted = !this.#stopped.delete(session) && this.#wentOn.has(session) === afterCrash;
    if (compact) this.#compacting.add(session);
    else if (!told && !turn && isNoted) return;
    if (told) this.#left.delete(session);
    if (told || turn === "stopping") this.#turns.delete(session);
    else if (turn) this.#turns.set(session, "told");
    if (afterCrash) this.#wentOn.add(session);
    else this.#wentOn.delete(session);
    this.#write(session);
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
