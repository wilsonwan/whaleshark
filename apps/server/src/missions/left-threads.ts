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

const partOf = ({ part }: LeftThread) => part;
const isMoreThanSuggested = ({ act }: LeftThread) => act !== "suggested";

interface Carried {
  items: ReadonlySet<string>;
  started: ReadonlySet<string>;
  /** Those that nothing but a suggestion told of. */
  suggested: ReadonlySet<string>;
  refused: Set<string>;
}

export type AskedStart = { part?: string | undefined; title?: string | undefined };

export const inLineNote =
  "One that is queued has not begun, so give it the new words as its detail with mission_part instead.";

/** Why no other thread starts yet, and what to do instead. */
export function goOnThere(links: string, count: number, waitsInLine: boolean): string {
  const [those, it, are, thread, titles] =
    count === 1
      ? ["that thread goes", "it", "it is", "a thread", "it a title that fits"]
      : ["those threads go", "them", "they are", "threads", "them titles that fit"];
  return `The message that had started ${links} was changed or taken back, and ${those} on with the new words. Write to ${it} with mission_follow_up, also when ${are} resolved or the message says to start ${thread}, and then give ${titles} with mission_part.${waitsInLine ? ` ${inLineNote}` : ""} If the message asks for something that has nothing to do with ${it}, or for more threads than before, call this again in the same way.`;
}

const key = (session: string) => "mission-left:" + session;

/**
 * The threads that a coordinator started or wrote to, or that were moved in, in the part of its chat
 * that the person took back, until a turn told it. The methods that write run in the caller's transaction.
 */
export class LeftThreads {
  readonly #db: DatabaseSync;
  readonly #carried = new Map<string, Carried>();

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

  /** The threads that a line in the chat still says were started or written to. */
  #standing(session: string): Set<string> {
    return new Set(this.#inChat(session, 0).filter(isMoreThanSuggested).map(partOf));
  }

  /**
   * Gives a turn of the coordinator all that is to be told, and the threads among them that go on
   * with the new message, as what had started them is gone. No message started one that was moved in.
   * It stays until that turn ended well.
   */
  carry(
    session: string,
    isMovedIn: (part: string) => boolean,
  ): { left: LeftThread[]; started: ReadonlySet<string> } {
    const left = this.#read(session);
    const standing = left.length ? this.#standing(session) : new Set<string>();
    const works = left.filter(({ act }) => act === "started" || act === "sent").map(partOf);
    const started = new Set(works.filter((part) => !standing.has(part) && !isMovedIn(part)));
    const others = new Set(left.filter(isMoreThanSuggested).map(partOf));
    this.#carried.set(session, {
      items: new Set(left.map(({ item }) => item)),
      started,
      suggested: new Set(left.map(partOf).filter((part) => !others.has(part))),
      refused: new Set(),
    });
    return { left, started };
  }

  /**
   * The threads that the running turn has to go on in before it starts another one, of those that
   * `known` finds. None when it wrote to one of them, asks for the same start again, or was refused
   * as often as there are such threads.
   */
  goOnFirst<T>(
    session: string,
    { part, title }: AskedStart,
    known: (started: ReadonlySet<string>) => T[],
  ): T[] {
    const carried = this.#carried.get(session);
    if (!carried?.started.size || (part !== undefined && carried.suggested.has(part))) return [];
    const { started, refused } = carried;
    const asked = JSON.stringify({ part, title });
    const threads = known(started);
    if (refused.has(asked) || refused.size >= threads.length) return [];
    const standing = this.#standing(session);
    if ([...started].some((one) => standing.has(one))) return [];
    refused.add(asked);
    return threads;
  }

  finish(session: string, isDone: boolean): void {
    const carried = this.#carried.get(session);
    this.#carried.delete(session);
    if (isDone && carried?.items.size)
      this.#write(
        session,
        this.#read(session).filter(({ item }) => !carried.items.has(item)),
      );
  }
}
