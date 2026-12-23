import type { Outcome, SessionSource } from "../sessions";

/** Names a picture that the person sent with the message `item`. */
export interface PictureRef {
  session: string;
  item: string;
  attachment: string;
}

const readsAtOnce = 3;

/** How much of the pictures shown last is kept, in characters of their addresses. */
export const maxKeptLength = 64 * 1024 * 1024;

const keyOf = ({ session, item, attachment }: PictureRef) =>
  JSON.stringify([session, item, attachment]);

export class Pictures {
  readonly #source: Pick<SessionSource, "readPicture">;
  readonly #kept = new Map<string, string>();
  readonly #reads = new Map<string, Promise<Outcome<string>>>();
  readonly #waiting: (() => void)[] = [];
  #length = 0;
  #running = 0;

  constructor(source: Pick<SessionSource, "readPicture">) {
    this.#source = source;
  }

  /** The picture as a `data:` URL, when it was read before. */
  kept(picture: PictureRef): string | undefined {
    return this.#kept.get(keyOf(picture));
  }

  /** Reads the picture. All who ask at the same time share one read. */
  read(picture: PictureRef): Promise<Outcome<string>> {
    const key = keyOf(picture);
    const known = this.#kept.get(key);
    if (known !== undefined) {
      this.#kept.delete(key);
      this.#kept.set(key, known);
      return Promise.resolve({ ok: true, value: known });
    }
    const running = this.#reads.get(key);
    if (running) return running;
    const read = this.#load(key, picture).finally(() => this.#reads.delete(key));
    this.#reads.set(key, read);
    return read;
  }

  async #load(key: string, picture: PictureRef) {
    if (this.#running >= readsAtOnce)
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    else this.#running++;
    try {
      const outcome = await this.#source.readPicture(
        picture.session,
        picture.item,
        picture.attachment,
      );
      if (outcome.ok) this.#keep(key, outcome.value);
      return outcome;
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#running--;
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
