import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { SessionLine } from "@whaleshark/protocol";
import { answerText, failureText, type Scrub } from "./session-line-text.ts";
import type { SessionRecord } from "./session-store.ts";
import type { SessionClock } from "./timeline.ts";

/** The shortest time between two changes of a step's text. */
export const stepIntervalMs = 2000;

/** The line a session shows, which holds back steps that follow each other too fast. */
export class LineFeed {
  #clock: SessionClock;
  #due: () => void;
  #shown: { line: SessionLine | null; at: number } | undefined;
  #timer: unknown;

  /** `due` is called when a step that was held back can be offered again. */
  constructor(clock: SessionClock, due: () => void) {
    this.#clock = clock;
    this.#due = due;
  }

  /** Undefined before the first offer. */
  get shown(): SessionLine | null | undefined {
    return this.#shown?.line;
  }

  /** Whether the shown line changed. */
  offer(line: SessionLine | null): boolean {
    const shown = this.#shown;
    const now = this.#clock.now();
    const same =
      shown?.line?.kind === line?.kind &&
      shown?.line?.text === line?.text &&
      shown?.line?.files === line?.files;
    if (shown && !same && line?.kind === "step" && shown.line?.kind === "step") {
      const wait = Math.min(shown.at + stepIntervalMs - now, stepIntervalMs);
      if (wait > 0) {
        this.#timer ??= this.#clock.setTimeout(() => {
          this.#timer = undefined;
          this.#due();
        }, wait);
        return false;
      }
    }
    this.dispose();
    if (shown && same) return false;
    this.#shown = { line, at: now };
    return true;
  }

  dispose(): void {
    if (this.#timer === undefined) return;
    this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}

export const lastAnswerQuery = `
  SELECT substr(json_extract(body, '$.text'), 1, 4000) AS text FROM timeline_items
  WHERE session_id = ? AND json_extract(body, '$.kind') = 'agent'
    AND trim(json_extract(body, '$.text'), char(9, 10, 13, 32)) <> ''
  ORDER BY seq DESC LIMIT 1`;

/** Reads the line of a session that neither works nor waits from the end of its stored timeline. */
export class RestingLines {
  #answer: StatementSync;
  #failure: StatementSync;
  #shortenPaths: (text: string) => string;

  constructor(db: DatabaseSync, shortenPaths = (text: string) => text) {
    this.#shortenPaths = shortenPaths;
    this.#answer = db.prepare(lastAnswerQuery);
    this.#failure = db.prepare(
      `SELECT substr(coalesce(json_extract(body, '$.why'), json_extract(body, '$.error')), 1, 4000) AS text FROM timeline_items
       WHERE session_id = ? AND json_extract(body, '$.kind') = 'turn-end'
       ORDER BY seq DESC LIMIT 1`,
    );
  }

  read(
    { id, state, limit }: Pick<SessionRecord, "id" | "state" | "limit">,
    hide: Scrub = (text) => text,
  ): SessionLine | null {
    const scrub: Scrub = (text, options) => this.#shortenPaths(hide(text, options));
    if (state === "error") {
      const error = limit ? "Reached the usage limit" : this.#text(this.#failure, id);
      return { kind: "answer", text: failureText(error, scrub) };
    }
    const text = answerText(this.#text(this.#answer, id), scrub);
    return text === "" ? null : { kind: "answer", text };
  }

  #text(statement: StatementSync, session: string): string {
    const text = statement.get(session)?.text;
    return typeof text === "string" ? text : "";
  }
}
