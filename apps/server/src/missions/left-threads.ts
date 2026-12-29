import type { DatabaseSync } from "node:sqlite";
import { threadMentionSchema } from "@whaleshark/protocol";
import { z } from "zod";

const leftSchema = z.array(
  z.object({ item: z.string(), act: z.string(), part: z.string(), session: z.string().nullable() }),
);
export type LeftThread = z.output<typeof leftSchema>[number];

const itemSchema = z.object({
  id: z.string(),
  act: z.string(),
  threads: z.array(threadMentionSchema),
});

const key = (session: string) => "mission-left:" + session;

/**
 * The threads that a coordinator started or wrote to in the part of its chat that the person took
 * back, until a turn told it. The methods that write run in the caller's transaction.
 */
export class LeftThreads {
  readonly #db: DatabaseSync;
  readonly #carried = new Map<string, ReadonlySet<string>>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  #read(session: string): LeftThread[] {
    const value = this.#db
      .prepare("SELECT value FROM settings WHERE name=?")
      .get(key(session))?.value;
    return typeof value === "string" ? (leftSchema.safeParse(JSON.parse(value)).data ?? []) : [];
  }

  #write(session: string, left: readonly LeftThread[]): void {
    if (left.length)
      this.#db
        .prepare("INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)")
        .run(key(session), JSON.stringify(left));
    else this.#db.prepare("DELETE FROM settings WHERE name=?").run(key(session));
  }

  #inChat(session: string, from: number): LeftThread[] {
    return this.#db
      .prepare(
        `SELECT body FROM timeline_items
        WHERE session_id=? AND seq>=? AND json_extract(body, '$.kind')='threads' ORDER BY seq`,
      )
      .all(session, from)
      .flatMap(({ body }) => {
        const item = itemSchema.safeParse(JSON.parse(String(body))).data;
        return (item?.threads ?? []).map(({ id, session }) => ({
          item: item!.id,
          act: item!.act,
          part: id,
          session,
        }));
      });
  }

  /** Before what stands in the chat from `from` on is taken out of it. */
  leaving(session: string, from: number): void {
    const gone = this.#inChat(session, from);
    if (gone.length) this.#write(session, [...this.#read(session), ...gone]);
  }

  /** Before what left the chat comes back in place of what stands in it from `from` on. */
  returning(session: string, from: number): void {
    const back = new Set(
      this.#db
        .prepare("SELECT id FROM left_items WHERE session_id=?")
        .all(session)
        .map(({ id }) => String(id)),
    );
    const before = this.#read(session);
    const gone = this.#inChat(session, from);
    if (before.length || gone.length)
      this.#write(session, [...before.filter(({ item }) => !back.has(item)), ...gone]);
  }

  /** Gives a turn of the coordinator all that is to be told. It stays until that turn ended well. */
  carry(session: string): LeftThread[] {
    const left = this.#read(session);
    this.#carried.set(session, new Set(left.map(({ item }) => item)));
    return left;
  }

  finish(session: string, isDone: boolean): void {
    const carried = this.#carried.get(session);
    this.#carried.delete(session);
    if (isDone && carried?.size)
      this.#write(
        session,
        this.#read(session).filter(({ item }) => !carried.has(item)),
      );
  }
}
