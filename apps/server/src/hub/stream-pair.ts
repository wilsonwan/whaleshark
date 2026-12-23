import { maxStreamData, type ForwardEndpoint } from "@whaleshark/protocol";

/** One direction. It holds the one piece that its writer gave until its reader took all of it. */
class Lane {
  isOver = false;
  #given: { data: Uint8Array; done: () => void } | undefined;
  #ending: (() => void) | undefined;
  #reader: { limit: number; done: (data: Uint8Array | null) => void } | undefined;

  write(data: Uint8Array, done: () => void): void {
    this.#given = { data, done };
    this.#move();
  }

  end(done: () => void): void {
    this.#ending = done;
    this.#move();
  }

  read(limit: number, done: (data: Uint8Array | null) => void): void {
    this.#reader = { limit, done };
    this.#move();
  }

  clear(): void {
    this.#given = this.#ending = this.#reader = undefined;
  }

  #move(): void {
    const reader = this.#reader;
    if (!reader) return;
    const given = this.#given;
    if (given) {
      const { data, done } = given;
      this.#reader = undefined;
      this.#given =
        data.length > reader.limit ? { data: data.subarray(reader.limit), done } : undefined;
      reader.done(data.subarray(0, reader.limit));
      if (!this.#given) done();
    } else if (this.#ending) {
      const done = this.#ending;
      this.#ending = this.#reader = undefined;
      this.isOver = true;
      reader.done(null);
      done();
    }
  }
}

/**
 * Two ends of which each gives what the other takes. A write is complete only once the other side
 * read it, so a side that does not read makes the other one wait. When one end is destroyed before
 * both directions ended, `cut` runs with the other end's number.
 */
export function streamPair(cut: (end: 0 | 1) => void): [ForwardEndpoint, ForwardEndpoint] {
  const lanes = [new Lane(), new Lane()] as const;
  let isCut = false;
  const end = (mine: 0 | 1): ForwardEndpoint => {
    const other = mine === 0 ? 1 : 0;
    return {
      readSize: maxStreamData,
      read: (limit, done) => lanes[other].read(limit, done),
      write: (data, done) => lanes[mine].write(data, done),
      end: (done) => lanes[mine].end(done),
      destroy: () => {
        if (isCut || lanes.every(({ isOver }) => isOver)) return;
        isCut = true;
        for (const lane of lanes) lane.clear();
        cut(other);
      },
    };
  };
  return [end(0), end(1)];
}
