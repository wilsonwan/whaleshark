import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { isEnd } from "./hold.ts";
import { newId, type News } from "./store.ts";

const deliverySchema = z.object({
  /** An older server takes all news up to this one as told, so none that is held comes before it. */
  last: z.number(),
  at: z.number(),
  ids: z.array(z.number()).optional(),
  room: z.string().optional(),
  wakes: z.record(z.string(), z.string()).optional(),
  files: z.record(z.string(), z.number()).optional(),
});

const newsKey = (session: string) => "mission-news:" + session;
const roomKey = (mission: string) => "mission-room:" + mission;
const wakeKey = (mission: string, part: string) =>
  "mission-wake:" + JSON.stringify([mission, part]);
const filesKey = (session: string) => "mission-files:" + session;

/**
 * Which news a turn of a coordinator carries, and what makes the end of a thread news at once. The
 * marks have a value of their own, so that a turn only takes away the ones that were there before.
 */
export class Telling {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  #get(name: string): string | undefined {
    const value = this.#db.prepare("SELECT value FROM settings WHERE name=?").get(name)?.value;
    return typeof value === "string" ? value : undefined;
  }

  #set(name: string, value: string): void {
    this.#db.prepare("INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)").run(name, value);
  }

  #clear(name: string, value: string): void {
    this.#db.prepare("DELETE FROM settings WHERE name=? AND value=?").run(name, value);
  }

  /** A message of the coordinator, or the start of a part that had a session, found no room. */
  refuse(mission: string): void {
    this.#set(roomKey(mission), newId());
  }

  wasRefused(mission: string): boolean {
    return this.#get(roomKey(mission)) !== undefined;
  }

  /** The next end of the thread is told without waiting for others. */
  wake(mission: string, part: string): void {
    this.#set(wakeKey(mission, part), newId());
  }

  wakes(mission: string, part: string): boolean {
    return this.#get(wakeKey(mission, part)) !== undefined;
  }

  forget(mission: string, part: string): void {
    this.#db.prepare("DELETE FROM settings WHERE name=?").run(wakeKey(mission, part));
  }

  /** The place in the timeline of a session of a thread up to which its files were told. */
  filesTold(session: string): number | undefined {
    const value = this.#get(filesKey(session));
    return value === undefined ? undefined : Number(value);
  }

  forgetFiles(session: string): void {
    this.#db.prepare("DELETE FROM settings WHERE name=?").run(filesKey(session));
  }

  /**
   * Notes the news that a turn carries. `partOf` gives the thread of a session, and `files` how far
   * the files of each session are told with it.
   */
  deliver(
    session: string,
    mission: string,
    entries: readonly News[],
    partOf: (session: string) => string | null | undefined,
    at: number,
    files: Record<string, number> = {},
  ): void {
    const ids = entries.map(({ id }) => id);
    const held = this.#db
      .prepare(
        `SELECT min(id) AS id FROM mission_news
        WHERE mission=? AND id NOT IN (SELECT value FROM json_each(?))`,
      )
      .get(mission, JSON.stringify(ids))?.id;
    const wakes: Record<string, string> = {};
    for (const { kind, session: from } of entries) {
      const part = from !== null && (isEnd({ kind }) || kind === "failed") ? partOf(from) : null;
      const value = part ? this.#get(wakeKey(mission, part)) : undefined;
      if (part && value !== undefined) wakes[part] = value;
    }
    const last = Math.max(...ids);
    const delivery: z.output<typeof deliverySchema> = {
      last: held == null ? last : Math.min(last, Number(held) - 1),
      at,
      ids,
      room: this.#get(roomKey(mission)),
      wakes,
      files,
    };
    this.#set(newsKey(session), JSON.stringify(delivery));
  }

  /** The ids of the news that the running turn carries. */
  carried(session: string): number[] {
    return this.#read(this.#get(newsKey(session)))?.ids ?? [];
  }

  #read(value: string | undefined): z.output<typeof deliverySchema> | undefined {
    return value === undefined ? undefined : deliverySchema.safeParse(JSON.parse(value)).data;
  }

  /** Forgets the news that was told. After a turn that did not end well all of it stays news. */
  finish(session: string, mission: string, isDone: boolean): void {
    const delivery = this.#read(this.#get(newsKey(session)));
    this.#db.prepare("DELETE FROM settings WHERE name=?").run(newsKey(session));
    if (!isDone || !delivery) return;
    const { last, at, ids, room, wakes = {}, files = {} } = delivery;
    if (ids)
      this.#db
        .prepare(
          "DELETE FROM mission_news WHERE mission=? AND id IN (SELECT value FROM json_each(?))",
        )
        .run(mission, JSON.stringify(ids));
    else this.#db.prepare("DELETE FROM mission_news WHERE mission=? AND id<=?").run(mission, last);
    this.#db.prepare("UPDATE missions SET told_at=? WHERE id=?").run(at, mission);
    if (room !== undefined) this.#clear(roomKey(mission), room);
    for (const [part, value] of Object.entries(wakes)) this.#clear(wakeKey(mission, part), value);
    for (const [from, place] of Object.entries(files)) this.#set(filesKey(from), String(place));
  }
}
