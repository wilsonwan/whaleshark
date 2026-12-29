import type { SessionClock } from "../timeline.ts";
import type { LibraryRow } from "./library-store.ts";

/** How long the first turn waits after the last file arrives, in milliseconds. */
export const filesQuietMs = 60_000;
/** The longest that the first turn waits for files, from when the project was made. */
export const longestFilesMs = 600_000;

interface Awaited {
  files: number;
  createdAt: number;
  begins: boolean;
  there: Set<string>;
  lastAt: number;
}

/**
 * The files that an app adds right after it made a project. Only the memory of the server has their
 * number, so after a restart nothing is awaited.
 */
export class FirstFiles {
  readonly #clock: SessionClock;
  readonly #awaited = new Map<string, Awaited>();

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  await(mission: string, files: number, createdAt: number, begins: boolean): void {
    for (const [id, other] of this.#awaited)
      if (!other.begins && this.#isOver(other)) this.forget(id);
    this.#awaited.set(mission, { files, createdAt, begins, there: new Set(), lastAt: createdAt });
  }

  /** Returns whether to set the timer for the first turn again. */
  changed(mission: string, rows: readonly LibraryRow[]): boolean {
    const awaited = this.#awaited.get(mission);
    if (!awaited) return false;
    const { there } = awaited;
    const before = there.size;
    for (const row of rows) {
      if (row.kind !== "file" || row.origin !== "person") continue;
      if (row.removedAt === null) there.add(row.id);
      else there.delete(row.id);
    }
    if (there.size <= before) return false;
    if (there.size >= awaited.files) this.forget(mission);
    else if (!this.#isOver(awaited)) awaited.lastAt = this.#clock.now();
    return awaited.begins;
  }

  /** Until when the first turn waits. */
  until(mission: string): number {
    const awaited = this.#awaited.get(mission);
    return awaited ? this.#end(awaited) : 0;
  }

  /** How many files are still on their way. After the wait there are none. */
  coming(mission: string): number {
    const awaited = this.#awaited.get(mission);
    return awaited && !this.#isOver(awaited) ? awaited.files - awaited.there.size : 0;
  }

  /** How many files did not come in time. */
  missed(mission: string): number {
    const awaited = this.#awaited.get(mission);
    return awaited ? awaited.files - awaited.there.size : 0;
  }

  forget(mission: string): void {
    this.#awaited.delete(mission);
  }

  #end({ createdAt, lastAt }: Awaited): number {
    return Math.min(lastAt + filesQuietMs, createdAt + longestFilesMs);
  }

  #isOver(awaited: Awaited): boolean {
    return this.#clock.now() >= this.#end(awaited);
  }
}

export const filesComing = (count: number) =>
  `${count === 1 ? "1 more file that the person chose for this project is" : `${count} more files that the person chose for this project are`} on the way. mission_file lists those that are there. Look again before you say that one is missing.`;

export const filesMissed = (count: number) =>
  `${count} of the files that the person chose did not arrive.`;
