import type { MessagePicture, Outcome, SessionSource } from "../sessions";

export interface PictureRef extends MessagePicture {
  session: string;
}

type Consumer = {
  priority: "preview" | "open";
  receive: (outcome: Outcome<string>) => void;
};

type Read = {
  picture: PictureRef;
  consumers: Set<Consumer>;
  running: boolean;
};

const readsAtOnce = 3;

/** How much of the pictures shown last is kept, in characters of their addresses. */
export const maxKeptLength = 64 * 1024 * 1024;

const keyOf = ({ session, kind, item, id }: PictureRef) =>
  JSON.stringify([session, kind, item, id]);

export class Pictures {
  readonly #source: Pick<SessionSource, "readPicture">;
  readonly #kept = new Map<string, string>();
  readonly #reads = new Map<string, Read>();
  #length = 0;
  #running = 0;

  constructor(source: Pick<SessionSource, "readPicture">) {
    this.#source = source;
  }

  /** The picture as a `data:` URL, when it was read before. */
  kept(picture: PictureRef): string | undefined {
    return this.#kept.get(keyOf(picture));
  }

  /** Shares a running read until the current page returns. Returns the unsubscribe function. */
  read(picture: PictureRef, priority: Consumer["priority"], receive: Consumer["receive"]) {
    const key = keyOf(picture);
    const known = this.#kept.get(key);
    if (known !== undefined) {
      this.#kept.delete(key);
      this.#kept.set(key, known);
      receive({ ok: true, value: known });
      return () => {};
    }
    const consumer = { priority, receive };
    let read = this.#reads.get(key);
    if (!read) {
      read = { picture, consumers: new Set(), running: false };
      this.#reads.set(key, read);
    }
    read.consumers.add(consumer);
    this.#startNext();
    return () => {
      if (read.consumers.delete(consumer) && !read.running && !read.consumers.size)
        this.#reads.delete(key);
    };
  }

  #startNext() {
    if (this.#running >= readsAtOnce) return;
    let next: Read | undefined;
    for (const read of this.#reads.values()) {
      if (read.running) continue;
      next ??= read;
      if ([...read.consumers].some(({ priority }) => priority === "open")) {
        next = read;
        break;
      }
    }
    if (!next) return;
    this.#running++;
    void this.#load(next);
  }

  async #load(read: Read) {
    const { session, ...named } = read.picture;
    const key = keyOf(read.picture);
    read.running = true;
    try {
      const outcome = await this.#source.readPicture(session, named, () => {
        if (read.consumers.size) return true;
        this.#reads.delete(key);
        return false;
      });
      if (!read.consumers.size) return;
      if (outcome.ok) this.#keep(key, outcome.value);
      for (const consumer of read.consumers) consumer.receive(outcome);
    } finally {
      if (this.#reads.get(key) === read) this.#reads.delete(key);
      this.#running--;
      this.#startNext();
    }
  }

  #keep(key: string, url: string) {
    this.#kept.set(key, url);
    this.#length += url.length;
    for (const [oldest, { length }] of this.#kept) {
      if (this.#length <= maxKeptLength || oldest === key) return;
      this.#kept.delete(oldest);
      this.#length -= length;
    }
  }
}

const stores = new WeakMap<SessionSource, Pictures>();

export function picturesOf(source: SessionSource): Pictures {
  const store = stores.get(source) ?? new Pictures(source);
  stores.set(source, store);
  return store;
}
