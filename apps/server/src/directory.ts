import { randomBytes } from "node:crypto";
import type {
  Cursor,
  DirectoryChanged,
  DirectorySubscribeResult,
  Entity,
  SessionEntity,
} from "@whaleshark/protocol";
import { maxEntityIdLength } from "@whaleshark/protocol";
import { quote } from "./log.ts";

type ScheduleEntity = Extract<Entity, { kind: "schedule" }>;

interface SessionObserver {
  changed(previous: SessionEntity | undefined, current: SessionEntity): void;
  removed?(id: string): void;
  scheduleChanged?(previous: ScheduleEntity | undefined, current: ScheduleEntity): void;
  log(line: string): void;
}

type Held<E> = E extends { data: infer D }
  ? Omit<E, "data"> & { data: Exclude<D, { removed: true }> }
  : never;

/** An entity as it is put in the directory: the directory stamps its `seq`. */
export type EntityChange = {
  [K in Entity["kind"]]: Omit<Extract<Entity, { kind: K }>, "seq">;
}[Entity["kind"]];

/** A new epoch: 128 random bits as 22 base64url characters. */
export function newEpoch(): string {
  return randomBytes(16).toString("base64url");
}

export const maxDirectoryArchived = 2000;

/** The most sessions a catch-up holds; past it the reply is a reset. */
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
  beforeSubscribe?: () => void;
  #seq = 0;
  #entities = new Map<string, Entity>();
  #archived = new Set<string>();
  #forgotten = 0;
  #listeners = new Set<{ listener: (change: DirectoryChanged) => void }>();
  #observers: SessionObserver[] = [];

  constructor(epoch = newEpoch()) {
    this.epoch = epoch;
  }

  observeSessions(observer: SessionObserver): void {
    this.#observers.push(observer);
  }

  /** The `seq` of the last change. */
  get seq(): number {
    return this.#seq;
  }

  get subscribers(): number {
    return this.#listeners.size;
  }

  /** An entity the directory holds. It holds no removed one. */
  get<K extends Entity["kind"]>(
    kind: K,
    id: string,
  ): Held<Extract<Entity, { kind: K }>> | undefined {
    return this.#entities.get(key(kind, id)) as Held<Extract<Entity, { kind: K }>> | undefined;
  }

  /**
   * Puts an entity's whole latest state in the directory, as one change: `seq` goes up by one and
   * stamps the entity, and every subscriber receives the change.
   */
  put(change: EntityChange): Entity {
    const seq = ++this.#seq;
    const entity = { ...change, seq } as Entity;
    const name = key(entity.kind, entity.id);
    const previous = entity.kind === "session" ? this.get("session", entity.id) : undefined;
    const previousSchedule =
      entity.kind === "schedule" ? this.get("schedule", entity.id) : undefined;
    this.#entities.delete(name);
    if ("removed" in entity.data || (entity.kind === "machine" && entity.data.deletedSession))
      this.#forgotten = seq;
    if (!("removed" in entity.data)) this.#entities.set(name, entity);
    this.#archived.delete(name);
    if (isArchived(entity)) {
      this.#archived.add(name);
      if (this.#archived.size > maxDirectoryArchived) this.#forgetOldestArchived();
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
    for (const observer of this.#observers) {
      if (entity.kind === "schedule") {
        try {
          observer.scheduleChanged?.(previousSchedule, entity);
        } catch {
          observer.log(`Could not observe the change to schedule ${entity.id}`);
        }
      }
      if (entity.kind === "session") {
        try {
          observer.changed(previous, entity);
        } catch {
          observer.log(
            `Could not observe the change to session ${quote(entity.id, maxEntityIdLength)}`,
          );
        }
      }
    }
    return entity;
  }

  /**
   * Drops sessions without a change of their own: the change that removes their project follows,
   * and a cursor from before it gets a reset.
   */
  forgetSessions(ids: Iterable<string>): void {
    for (const id of ids) {
      const name = key("session", id);
      const entity = this.#entities.get(name);
      this.#entities.delete(name);
      this.#archived.delete(name);
      if (entity) this.#forgotten = Math.max(this.#forgotten, entity.seq);
      for (const observer of this.#observers) {
        try {
          observer.removed?.(id);
        } catch {
          observer.log(`Could not observe the removal of session ${quote(id, maxEntityIdLength)}`);
        }
      }
    }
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
   * change it let go of, or when more than `maxCatchUpSessions` sessions changed after it, the reply is a reset
   * that holds every entity but the archived sessions. Otherwise it holds every entity changed
   * after the cursor, at its latest state, archived sessions among them.
   */
  subscribe(
    cursor: Cursor | undefined,
    listener: (change: DirectoryChanged) => void,
  ): DirectorySubscription {
    this.beforeSubscribe?.();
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
