/** How long no file may come before the first turn goes ahead without the rest. */
export const filesQuietMs = 60_000;
/** The longest that the first turn waits for files, from when the project was made. */
export const longestFilesMs = 600_000;

interface Options {
  now: () => number;
  /** How many files of the person the project has. */
  there: (mission: string) => number;
}

interface Awaited {
  files: number;
  createdAt: number;
  there: number;
  lastAt: number;
}

/**
 * The files that an app adds right after it made a project. Only the memory of the server has their
 * number, so after a restart nothing is awaited.
 */
export class FirstFiles {
  readonly #options: Options;
  readonly #awaited = new Map<string, Awaited>();

  constructor(options: Options) {
    this.#options = options;
  }

  await(mission: string, files: number, createdAt: number): void {
    this.#awaited.set(mission, { files, createdAt, there: 0, lastAt: createdAt });
  }

  /** Looks what came. Returns whether the project awaited files. */
  look(mission: string): boolean {
    const awaited = this.#awaited.get(mission);
    if (!awaited) return false;
    const there = this.#options.there(mission);
    if (there >= awaited.files) this.#awaited.delete(mission);
    else if (there > awaited.there && !this.#isOver(awaited)) awaited.lastAt = this.#options.now();
    awaited.there = there;
    return true;
  }

  /** Until when the first turn waits. */
  until(mission: string): number {
    const awaited = this.#awaited.get(mission);
    return awaited ? this.#end(awaited) : 0;
  }

  /** How many files are still on their way. After the wait there are none. */
  coming(mission: string): number {
    const awaited = this.#awaited.get(mission);
    return awaited && !this.#isOver(awaited) ? awaited.files - awaited.there : 0;
  }

  /** How many files did not come in time. */
  missed(mission: string): number {
    const awaited = this.#awaited.get(mission);
    return awaited ? awaited.files - awaited.there : 0;
  }

  forget(mission: string): void {
    this.#awaited.delete(mission);
  }

  #end({ createdAt, lastAt }: Awaited): number {
    return Math.min(lastAt + filesQuietMs, createdAt + longestFilesMs);
  }

  #isOver(awaited: Awaited): boolean {
    return this.#options.now() >= this.#end(awaited);
  }
}

export const filesComing = (count: number) =>
  `${count === 1 ? "1 more file that the person chose for this project is" : `${count} more files that the person chose for this project are`} on the way. mission_file lists those that are there. Look again before you say that one is missing.`;

export const filesMissed = (count: number) =>
  `${count} of the files that the person chose did not arrive.`;
