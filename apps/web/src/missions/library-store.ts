import type { MissionLibraryEntry, Result } from "@whaleshark/protocol";
import { useEffect, useSyncExternalStore } from "react";
import { MissionError, type Missions } from "../sessions";

export type Library = Result<"missions.library">;

export interface ShownLibrary {
  /** The list as last read, with the answers that came since. */
  list: Library | undefined;
  failure: string;
}

type Entries = readonly MissionLibraryEntry[];
type Change = (entries: Entries) => Entries;

const isSame = (a: MissionLibraryEntry, b: MissionLibraryEntry) =>
  JSON.stringify(a) === JSON.stringify(b);

/** `next`, where each entry that did not change is the object that `before` has. */
function keepObjects(before: Entries, next: Entries): Entries {
  const known = new Map(before.map((entry) => [entry.id, entry]));
  const merged = next.map((entry) => {
    const old = known.get(entry.id);
    return old && isSame(old, entry) ? old : entry;
  });
  const isUnchanged =
    merged.length === before.length && merged.every((entry, index) => entry === before[index]);
  return isUnchanged ? before : merged;
}

/** Puts an entry into the list, in the place of the one with its id or its path. */
export const withEntry =
  (entry: MissionLibraryEntry): Change =>
  (entries) => [...entries.filter(({ id, path }) => id !== entry.id && path !== entry.path), entry];

/** Takes an entry out of the list, a folder with all that is in it. */
export const withoutEntry =
  ({ id, path, kind }: MissionLibraryEntry): Change =>
  (entries) =>
    entries.filter(
      (entry) => entry.id !== id && !(kind === "folder" && entry.path.startsWith(`${path}/`)),
    );

/** The files of one project: read while they are shown, and again for each change. */
export class ProjectLibrary {
  readonly #store: Missions;
  readonly #id: string;
  readonly #listeners = new Set<() => void>();
  #shown: ShownLibrary = { list: undefined, failure: "" };
  /** The `changedAt` that the list was read for. */
  #readFor: number | undefined;
  #reading: Promise<void> | undefined;
  /** The answers that came while a list was being read. It may be older than they are. */
  #answers: Change[] = [];
  #followers = 0;

  constructor(store: Missions, id: string) {
    this.#store = store;
    this.#id = id;
  }

  snapshot = () => this.#shown;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Reads the list now if it is not the latest, and after each change, until the returned call. */
  follow = () => {
    this.#followers++;
    const check = () => this.#check();
    const stops = [this.#store.subscribe(check), this.#store.subscribeLibrary(check)];
    check();
    return () => {
      this.#followers--;
      for (const stop of stops) stop();
    };
  };

  retry = () => {
    this.#publish({ ...this.#shown, failure: "" });
    void this.#read();
  };

  dismissFailure(problem: unknown) {
    if (problem !== this.#problem || !this.#shown.failure) return;
    this.#publish({ ...this.#shown, failure: "" });
    this.#check();
  }

  /** The latest list, read first when there was a change. Rejects when it cannot be read. */
  async latest(): Promise<Library> {
    while (this.#isOutdated()) await this.#read(true);
    return this.#shown.list!;
  }

  /** Shows what the server answered to a change. */
  apply(...changes: readonly Change[]) {
    if (this.#reading) this.#answers.push(...changes);
    const { list } = this.#shown;
    if (list) this.#publish({ ...this.#shown, list: changed(list, list, changes) });
  }

  #publish(next: ShownLibrary) {
    this.#shown = next;
    for (const listener of this.#listeners) listener();
  }

  #changedAt = () => this.#store.library(this.#id)?.changedAt;

  #isOutdated() {
    if (!this.#shown.list) return true;
    const changedAt = this.#changedAt();
    return changedAt !== undefined && changedAt !== this.#readFor;
  }

  #check() {
    const { connection, hasLibrary, rows } = this.#store.snapshot();
    if (!this.#followers || connection === undefined || !hasLibrary || !rows.has(this.#id)) return;
    if (this.#isOutdated() && !this.#shown.failure) void this.#read();
    else if (this.#shown.failure && this.#changedAt() !== this.#failedFor) this.retry();
  }

  #failedFor: number | undefined;

  #read(throws = false): Promise<void> {
    this.#reading ??= this.#load().finally(() => {
      this.#reading = undefined;
      this.#check();
    });
    return throws ? this.#reading.then(() => this.#throwFailure()) : this.#reading;
  }

  #problem: MissionError | undefined;
  #throwFailure() {
    if (this.#problem) throw this.#problem;
  }

  async #load() {
    const readFor = this.#changedAt();
    this.#answers = [];
    this.#problem = undefined;
    try {
      const read = await this.#store.call("missions.library", { id: this.#id });
      this.#readFor = readFor;
      const list = changed(this.#shown.list, read, this.#answers);
      if (list !== this.#shown.list || this.#shown.failure) this.#publish({ list, failure: "" });
    } catch (problem) {
      this.#problem =
        problem instanceof MissionError ? problem : new MissionError("Could not read the files.");
      this.#failedFor = readFor;
      if (this.#problem.code !== "lost")
        this.#publish({ ...this.#shown, failure: this.#problem.message });
    }
  }
}

function changed(before: Library | undefined, next: Library, changes: readonly Change[]): Library {
  const read = changes.reduce((entries, change) => change(entries), next.entries as Entries);
  const entries = keepObjects(before?.entries ?? [], read);
  if (
    before &&
    entries === before.entries &&
    JSON.stringify(before.limits) === JSON.stringify(next.limits)
  )
    return before;
  const bytes = entries.reduce((sum, { size }) => sum + size, 0);
  return { entries: entries as Library["entries"], bytes, limits: next.limits };
}

/** Gives the one object of each project of a store, made when it is asked for first. */
export function onePerProject<T>(make: (store: Missions, id: string) => T) {
  const all = new WeakMap<Missions, Map<string, T>>();
  return (store: Missions, id: string): T => {
    const own = all.get(store) ?? new Map<string, T>();
    all.set(store, own);
    const one = own.get(id) ?? make(store, id);
    own.set(id, one);
    return one;
  };
}

export const libraryOf = onePerProject((store, id) => new ProjectLibrary(store, id));

/** The files of a project, kept up to date while the caller is on the screen. */
export function useLibrary(
  store: Missions,
  id: string,
): ShownLibrary & { library: ProjectLibrary } {
  const library = libraryOf(store, id);
  useEffect(() => library.follow(), [library]);
  return {
    ...useSyncExternalStore(library.subscribe, library.snapshot, library.snapshot),
    library,
  };
}
