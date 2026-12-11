import { randomBytes } from "node:crypto";
import type {
  Cursor,
  DirectoryChanged,
  DirectorySubscribeResult,
  Entity,
} from "@whaleshark/protocol";

/** An entity as it is put in the directory: the directory stamps its `seq`. */
export type EntityChange = {
  [K in Entity["kind"]]: Omit<Extract<Entity, { kind: K }>, "seq">;
}[Entity["kind"]];

/** A new epoch: 128 random bits as 22 base64url characters. */
export function newEpoch(): string {
  return randomBytes(16).toString("base64url");
}

/** The most archived sessions the directory holds. */
export const maxHeldArchived = 2000;

/**
 * The most sessions a catch-up holds; past it the reply is a reset. With the cap on sessions that
 * are not archived, it keeps a catch-up inside one frame.
 */
export const maxCatchUpSessions = 2000;

function isArchived(entity: Entity): boolean {
  return entity.kind === "session" && typeof entity.data.archivedAt === "number";
}

/** A subscription to the directory: the reply that starts it, and how to end it. */
export interface DirectorySubscription {
  result: DirectorySubscribeResult;
  unsubscribe: () => void;
}

/**
 * The directory: the latest state of each entity the server owns, held in memory, with a sequence
 * number for every change. It is built at each start with a fresh epoch, and `seq` starts at 0.
 *
 * Everything here is synchronous. A subscription's reply is built and its listener attached in one
 * step, and a change reaches every listener before `put` returns, so no change can fall between a
 * reply and the first event after it.
 */
export class Directory {
  readonly epoch: string;
  #seq = 0;
  /** Each entity by its kind and id, in the order of their last change. */
  #entities = new Map<string, Entity>();
  /** The archived sessions held, by key, in the order of their last change. */
  #archived = new Set<string>();
  /** The `seq` of the newest change the directory let go of: a cursor below it gets a reset. */
  #forgotten = 0;
  #listeners = new Set<{ listener: (change: DirectoryChanged) => void }>();

  constructor(epoch = newEpoch()) {
    this.epoch = epoch;
  }

  /** The `seq` of the last change. */
  get seq(): number {
    return this.#seq;
  }

  /** The number of subscriptions attached. */
  get subscribers(): number {
    return this.#listeners.size;
  }

  /** The entity of a kind and id, if the directory has it. */
  get<K extends Entity["kind"]>(kind: K, id: string): Extract<Entity, { kind: K }> | undefined {
    return this.#entities.get(key(kind, id)) as Extract<Entity, { kind: K }> | undefined;
  }

  /**
   * Puts an entity's whole latest state in the directory, as one change: `seq` goes up by one and
   * stamps the entity, and every subscriber receives the change.
   */
  put(change: EntityChange): Entity {
    const seq = ++this.#seq;
    const entity = { ...change, seq } as Entity;
    const name = key(entity.kind, entity.id);
    // Deleting first keeps the map in the order of the last change.
    this.#entities.delete(name);
    this.#entities.set(name, entity);
    this.#archived.delete(name);
    if (isArchived(entity)) {
      this.#archived.add(name);
      if (this.#archived.size > maxHeldArchived) this.#forgetOldestArchived();
    }
    const event: DirectoryChanged = {
      epoch: this.epoch,
      previous: seq - 1,
      seq,
      entities: [entity],
    };
    // A listener may end its own or another subscription while it is called; a Set visits only
    // the entries still in it.
    for (const entry of this.#listeners) entry.listener(event);
    return entity;
  }

  #forgetOldestArchived(): void {
    const [oldest] = this.#archived;
    if (oldest === undefined) return;
    this.#archived.delete(oldest);
    const entity = this.#entities.get(oldest);
    this.#entities.delete(oldest);
    if (entity) this.#forgotten = Math.max(this.#forgotten, entity.seq);
  }

  /**
   * Builds the reply to `directory.subscribe` for a cursor and attaches the listener, in one step.
   * Without a cursor, with one from another epoch, with one ahead of the directory or below a
   * change it let go of, or when more than 2,000 sessions changed after it, the reply is a reset
   * that holds every entity but the archived sessions. Otherwise it holds every entity changed
   * after the cursor, at its latest state, archived sessions among them.
   */
  subscribe(
    cursor: Cursor | undefined,
    listener: (change: DirectoryChanged) => void,
  ): DirectorySubscription {
    const caughtUp = cursor === undefined ? undefined : this.#catchUp(cursor);
    const reset = caughtUp === undefined;
    const entities =
      caughtUp ?? [...this.#entities.values()].filter((entity) => !isArchived(entity));
    const entry = { listener };
    this.#listeners.add(entry);
    return {
      result: { epoch: this.epoch, seq: this.#seq, reset, entities },
      unsubscribe: () => {
        this.#listeners.delete(entry);
      },
    };
  }

  #catchUp(cursor: Cursor): Entity[] | undefined {
    if (cursor.epoch !== this.epoch || cursor.seq > this.#seq || cursor.seq < this.#forgotten) {
      return undefined;
    }
    const entities: Entity[] = [];
    let sessions = 0;
    for (const entity of this.#entities.values()) {
      if (entity.seq <= cursor.seq) continue;
      if (entity.kind === "session" && ++sessions > maxCatchUpSessions) return undefined;
      entities.push(entity);
    }
    return entities;
  }
}

function key(kind: string, id: string): string {
  return `${kind}\u0000${id}`;
}
