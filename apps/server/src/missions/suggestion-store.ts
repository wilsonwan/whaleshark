import type { DatabaseSync } from "node:sqlite";
import {
  agentIdSchema,
  entityIdSchema,
  maxSuggestionLineLength,
  modelIdSchema,
  partHasRun,
  thinkingLevelIdSchema,
} from "@whaleshark/protocol";
import { z } from "zod";
import type { ThreadRow } from "./store.ts";
import { startMessageSchema } from "./waiting-starts.ts";

const flag = z.literal(true).optional().catch(undefined);
const name = z.string().min(1).optional().catch(undefined);

const choices = z.object({
  about: z
    .string()
    .transform((text) => Array.from(text).slice(0, maxSuggestionLineLength).join(""))
    .optional()
    .catch(undefined),
  folder: entityIdSchema.optional().catch(undefined),
  worktree: z.boolean().optional().catch(undefined),
  baseBranch: name,
  branch: name,
  agent: agentIdSchema.optional().catch(undefined),
  model: modelIdSchema.optional().catch(undefined),
  thinkingLevel: thinkingLevelIdSchema.optional().catch(undefined),
  /** The person changed the task. */
  changed: flag,
  /** It is a part that the coordinator only planned, and not a suggestion. */
  planned: flag,
  /** The coordinator goes on after the first end of it. */
  wakeMe: flag,
});

const startSchema = choices.extend({
  /** The coordinator put it into the line, and the chat has its line already. */
  fromCoordinator: flag,
  /** What it begins with, in place of its task in the plan. */
  message: startMessageSchema.optional().catch(undefined),
  /** Only for a retry on another computer. With preview, the detail came from the task. */
  awayRetry: z
    .object({ task: z.string(), start: choices, preview: flag })
    .optional()
    .catch(undefined),
});

/** What is kept of a thread until it starts, beside its task. What is left out stays open. */
export type StoredStart = z.output<typeof startSchema>;

/** Undefined when nothing is stored. What cannot be read counts as a suggestion without choices. */
export function readStart(text: string | null | undefined): StoredStart | undefined {
  if (text == null) return undefined;
  try {
    return startSchema.safeParse(JSON.parse(text)).data ?? {};
  } catch {
    return {};
  }
}

export const isSuggested = (row: Pick<ThreadRow, "start"> | undefined): boolean => {
  const start = readStart(row?.start);
  return start !== undefined && !start.planned;
};

/** The suggestions, the line of those that wait for room, and the cards that name them. */
export class SuggestionStore {
  readonly #db: DatabaseSync;
  readonly #cards = new Map<string, ReadonlyMap<string, string>>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Makes it a suggestion that waits for the person, whatever became of it before. */
  suggest(mission: string, part: string, start: StoredStart, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET start=?, waits_since=NULL, problem=NULL, dismissed_at=NULL,
        updated=? WHERE mission=? AND part=?`,
      )
      .run(JSON.stringify(start), now, mission, part);
  }

  setStart(mission: string, part: string, start: StoredStart, now: number): void {
    this.#db
      .prepare("UPDATE mission_threads SET start=?, updated=? WHERE mission=? AND part=?")
      .run(JSON.stringify(start), now, mission, part);
  }

  /** Puts it at the end of the line, also when the person had turned it down. */
  enter(mission: string, part: string, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET waits_since=max(?1, coalesce((SELECT max(waits_since)+1
          FROM mission_threads WHERE mission=?2), 0)), problem=NULL, dismissed_at=NULL, updated=?1
        WHERE mission=?2 AND part=?3`,
      )
      .run(now, mission, part);
  }

  /** The parts that wait for room, the one that waits longest first. */
  line(mission: string): string[] {
    return this.#db
      .prepare(
        `SELECT t.part, p.state FROM mission_parts p
        CROSS JOIN mission_threads t ON t.mission=p.mission AND t.part=p.id
        WHERE p.mission=? AND t.waits_since IS NOT NULL AND t.dismissed_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM mission_sessions s WHERE s.mission=t.mission AND s.part=t.part)
        ORDER BY t.waits_since, p.position`,
      )
      .all(mission)
      .filter(({ state }) => !partHasRun(String(state)))
      .map((row) => String(row.part));
  }

  /** Takes all threads of a mission out of the line. */
  leaveLine(mission: string, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET waits_since=NULL, updated=?
        WHERE mission=? AND waits_since IS NOT NULL`,
      )
      .run(now, mission);
  }

  fail(mission: string, part: string, problem: string, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET waits_since=NULL, problem=?, updated=?
        WHERE mission=? AND part=? AND waits_since IS NOT NULL`,
      )
      .run(problem, now, mission, part);
  }

  started(mission: string, part: string, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET start=NULL, waits_since=NULL, problem=NULL, updated=?
        WHERE mission=? AND part=?
          AND (start IS NOT NULL OR waits_since IS NOT NULL OR problem IS NOT NULL)`,
      )
      .run(now, mission, part);
  }

  /** The newest card in the chat of a coordinator that names each part. */
  cards(session: string): ReadonlyMap<string, string> {
    let cards = this.#cards.get(session);
    if (!cards) {
      const rows = this.#db
        .prepare(
          `SELECT i.id AS item, json_extract(t.value, '$.id') AS part
          FROM timeline_items i, json_each(i.body, '$.threads') t
          WHERE i.session_id=? AND json_extract(i.body, '$.kind')='threads'
            AND json_extract(i.body, '$.act')='suggested' ORDER BY i.seq`,
        )
        .all(session);
      cards = new Map(rows.map((row) => [String(row.part), String(row.item)]));
      this.#cards.set(session, cards);
    }
    return cards;
  }

  /** After the chat got a card, or some of it left or came back. */
  forgetCards(session: string): void {
    this.#cards.delete(session);
  }
}
