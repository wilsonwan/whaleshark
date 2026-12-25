import type { DatabaseSync } from "node:sqlite";
import { maxNoticeLength, type SessionBackground } from "@whaleshark/protocol";
import { cutString } from "./item-size.ts";

/**
 * How long the server runs before it lets sessions go on, so that a new version that is taken back
 * and a server that crashes at its start begin no turn.
 */
export const goOnAfterMs = 15_000;

/**
 * How long what ended stays written down. A stop of the computer or of the service ends the agents
 * at the same moment as the server, which may hear of it before its own signal.
 */
export const forgetAfterMs = 3_000;

const mostNamed = 5;
const longestName = 80;

/** Something of an agent that a restart cut off. `session` is there for a subagent that is one. */
export interface CutWork {
  kind: string;
  text: string;
  session?: string;
}

const kindNames: Partial<Record<string, string>> = {
  subagent: "the subagent ",
  command: "the command ",
};

function lines(works: readonly CutWork[], detail: (work: CutWork) => string): string {
  const [only] = works;
  const name = (work: CutWork) =>
    `${kindNames[work.kind] ?? ""}“${cutString(work.text, longestName)}”${detail(work)}`;
  const start = "Whaleshark restarted, and what still ran in the background ended:";
  if (works.length === 1 && only)
    return `${start} ${name(only)}. Start it again if you still need it.`;
  const named = works.slice(0, mostNamed).map((work) => `- ${name(work)}`);
  if (works.length > mostNamed) named.push(`- ${works.length - mostNamed} more`);
  return `${start}\n\n${named.join("\n")}\n\nStart them again if you still need them.`;
}

/** What the conversation shows. */
export const cutOffNotice = (works: readonly CutWork[]) =>
  cutString(
    lines(works, () => ""),
    maxNoticeLength,
  );

/** What the agent is told. */
export const cutOffPrompt = (works: readonly CutWork[]) =>
  `[From Whaleshark, not written by the person] ${lines(works, ({ session }) =>
    session === undefined ? "" : ` (${session}, read what it did with subagent_read)`,
  )}`;

/** Keeps what runs in the background of each session, for the start after a restart. */
export class CutOffStore {
  #db: DatabaseSync;
  /** What the last run of the server left, until its agent was told. */
  #left = new Map<string, CutWork[]>();
  /** What was written down of what runs now. */
  #running = new Map<string, CutWork[]>();
  /** The sessions whose last turn was begun because of a restart. */
  #wentOn = new Set<string>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Reads what the last run of the server left. */
  load(): void {
    const rows = this.#db.prepare("SELECT session_id, works, went_on FROM background_work").all();
    for (const row of rows) {
      const id = String(row.session_id);
      const works = JSON.parse(String(row.works)) as CutWork[];
      if (works.length) this.#left.set(id, works);
      if (row.went_on === 1) this.#wentOn.add(id);
    }
  }

  get sessions(): string[] {
    return [...this.#left.keys()];
  }

  left(session: string): readonly CutWork[] | undefined {
    return this.#left.get(session);
  }

  /** Whether the session's last turn was one that a restart began, so that another is not. */
  wentOn(session: string): boolean {
    return this.#wentOn.has(session);
  }

  /** Adds a subagent that is a session of its own to what the last run left. */
  addChild(parent: string, child: string, title: string): void {
    const works = this.#left.get(parent) ?? [];
    this.#left.set(parent, [...works, { kind: "subagent", text: title, session: child }]);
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
  turnBegins(session: string, { goesOn, told }: { goesOn: boolean; told: boolean }): void {
    if (!told && this.#wentOn.has(session) === goesOn) return;
    if (told) this.#left.delete(session);
    if (goesOn) this.#wentOn.add(session);
    else this.#wentOn.delete(session);
    this.#write(session);
  }

  #write(session: string): void {
    const works = [...(this.#left.get(session) ?? []), ...(this.#running.get(session) ?? [])];
    const wentOn = this.#wentOn.has(session);
    if (!works.length && !wentOn) {
      this.#db.prepare("DELETE FROM background_work WHERE session_id = ?").run(session);
      return;
    }
    this.#db
      .prepare(
        `INSERT INTO background_work (session_id, works, went_on) VALUES (?, ?, ?)
         ON CONFLICT (session_id) DO UPDATE SET works = excluded.works, went_on = excluded.went_on`,
      )
      .run(session, JSON.stringify(works), Number(wentOn));
  }
}
