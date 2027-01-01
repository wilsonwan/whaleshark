import { legacyAttachmentLimits, missionLimits } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { plainText } from "../git";
import type { Chosen, ChosenFile } from "./chosen-files";
import type { AddingReport, Answer } from "./library-add";
import { foldersAbove, planAdding, type Held, type PlannedFile } from "./library-plan";
import { fileCount } from "./library-words";

/** A file, or a copied folder with all that is in it. */
export interface FormRow {
  name: string;
  isFolder: boolean;
  files: readonly ChosenFile[];
  /** What was left out of the folder. */
  leftOut: number;
}

export interface FormFilesState {
  /** In the order in which they were added. */
  rows: readonly FormRow[];
  isReading: boolean;
  /** Whether the project is made as soon as all is read. */
  isAwaited: boolean;
  question: { taken: readonly string[]; hasOthers: boolean } | undefined;
  /** What does not fit, until the person dismisses it. */
  report: Pick<AddingReport, "refusals" | "notAdded" | "leftOut"> | undefined;
  /** What a screen reader hears. */
  said: string;
}

type Reading = (signal: AbortSignal) => Chosen | Promise<Chosen>;

const limits: Held["limits"] = {
  files: missionLimits.library,
  folders: missionLimits.libraryFolders,
  bytes: missionLimits.libraryBytes,
  fileBytes: legacyAttachmentLimits.fileBytes,
};

const noFiles = "There are no files in what you chose.";
const useTheFolder = "To let threads work in the folder itself, choose Folder with the plus.";

export const filesOf = (rows: readonly FormRow[]) => rows.flatMap(({ files }) => files);

export const sizeOf = ({ files }: FormRow) => files.reduce((sum, { file }) => sum + file.size, 0);

function heldIn(rows: readonly FormRow[]): Held {
  const files = filesOf(rows);
  const folders = new Set(files.flatMap(({ path }) => [...foldersAbove(path)]));
  return {
    entries: [
      ...[...folders].map((path) => ({ kind: "folder" as const, path, size: 0 })),
      ...files.map(({ path, file }) => ({ kind: "file" as const, path, size: file.size })),
    ],
    bytes: files.reduce((sum, { file }) => sum + file.size, 0),
    limits,
  };
}

function withFiles(
  rows: readonly FormRow[],
  added: readonly PlannedFile[],
  folders: Chosen["folders"],
): readonly FormRow[] {
  const next = new Map(
    rows.map((row) => [
      row.name,
      { ...row, files: new Map(row.files.map((one) => [one.path, one])) },
    ]),
  );
  for (const { isTaken: _, ...one } of added) {
    const [name = ""] = one.path.split("/");
    const row = next.get(name) ?? {
      name,
      isFolder: one.path !== name,
      files: new Map<string, ChosenFile>(),
      leftOut: 0,
    };
    row.files.set(one.path, one);
    next.set(name, row);
  }
  for (const [name, leftOut] of folders) {
    const row = next.get(name.normalize("NFC"));
    if (row?.isFolder) row.leftOut = Math.max(row.leftOut, leftOut);
  }
  return [...next.values()].map((row) => ({ ...row, files: [...row.files.values()] }));
}

/**
 * The files in the form of a new project. They stay in the app until the project is made, and every
 * limit that is known without a server is checked as they are chosen.
 */
export class FormFiles {
  readonly #listeners = new Set<() => void>();
  readonly #waiting: Reading[] = [];
  #state: FormFilesState = {
    rows: [],
    isReading: false,
    isAwaited: false,
    question: undefined,
    report: undefined,
    said: "",
  };
  #stop = new AbortController();
  #isRunning = false;
  #reply: ((answer: Answer) => void) | undefined;

  snapshot = () => this.#state;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  add(chosen: Reading) {
    this.#waiting.push(chosen);
    if (!this.#isRunning) void this.#run();
  }

  /** Ends the reading. What is in the form stays. */
  stop = () => {
    this.#waiting.length = 0;
    this.#stop.abort();
    this.#reply?.("cancel");
    if (this.#state.isAwaited) this.setAwaited(false);
  };

  answer = (answer: Answer) => this.#reply?.(answer);

  takeOut = (name: string) =>
    this.#publish({ rows: this.#state.rows.filter((row) => row.name !== name), said: "" });

  dismissReport = () => this.#publish({ report: undefined });

  setAwaited = (isAwaited: boolean) => this.#publish({ isAwaited });

  #publish(change: Partial<FormFilesState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** What does not fit stops a project that waits to be made, so that the person sees it first. */
  #report(refusals: readonly string[], notAdded: Chosen["notAdded"]) {
    if (!refusals.length && !notAdded.length) return;
    const before = this.#state.report;
    this.#publish({
      isAwaited: false,
      report: {
        refusals: [...(before?.refusals ?? []), ...refusals],
        notAdded: [...(before?.notAdded ?? []), ...notAdded],
        leftOut: 0,
      },
    });
  }

  async #run() {
    this.#isRunning = true;
    for (let read = this.#waiting.shift(); read; read = this.#waiting.shift()) {
      this.#stop = new AbortController();
      const { signal } = this.#stop;
      const stopped = new Promise<undefined>((resolve) =>
        signal.addEventListener("abort", () => resolve(undefined), { once: true }),
      );
      this.#publish({ isReading: true, said: "" });
      let chosen: Chosen | undefined;
      try {
        chosen = await Promise.race([read(signal), stopped]);
      } catch {
        if (!signal.aborted) this.#report(["What you chose could not be read. Try again."], []);
      }
      if (chosen && !signal.aborted) await this.#take(chosen);
    }
    this.#isRunning = false;
    this.#publish({ isReading: false });
  }

  async #take({ files: chosen, notAdded, folders }: Chosen) {
    if (!chosen.length && !notAdded.length) return this.#report([noFiles], []);
    const held = heldIn(this.#state.rows);
    const plan = planAdding(held, "", chosen);
    const refusal = (reason: string) =>
      ["Nothing was added.", reason, ...(folders.size ? [useTheFolder] : [])].join(" ");
    const found = new Set([...chosen, ...notAdded].map(({ path }) => path.split("/")[0]));
    const empty = [...folders.keys()].filter((name) => !found.has(name));
    this.#report(
      [
        ...empty.map((name) => `There are no files in “${name}”.`),
        ...(plan.refusal ? [refusal(plan.refusal)] : []),
      ],
      [...notAdded, ...plan.notAdded],
    );
    if (plan.refusal) return;
    const taken = plan.files.filter(({ isTaken }) => isTaken);
    const others = plan.files.filter(({ isTaken }) => !isTaken);
    const answer = taken.length ? await this.#ask(taken, others.length > 0) : "replace";
    if (answer === "cancel") return;
    if (answer === "others") {
      const rest = planAdding(held, "", others);
      if (rest.refusal) return this.#report([refusal(rest.refusal)], []);
    }
    const added = answer === "others" ? others : plan.files;
    if (!added.length) return;
    const [first] = added;
    this.#publish({
      rows: withFiles(this.#state.rows, added, folders),
      said:
        added.length === 1 && !first!.isFromFolder
          ? `Added ${plainText(first!.path)}`
          : `Added ${fileCount(added.length)}`,
    });
  }

  async #ask(taken: readonly PlannedFile[], hasOthers: boolean): Promise<Answer> {
    const answer = await new Promise<Answer>((resolve) => {
      this.#reply = resolve;
      this.#publish({
        isAwaited: false,
        isReading: false,
        question: { taken: taken.map(({ path }) => path), hasOthers },
      });
    });
    this.#reply = undefined;
    this.#publish({ question: undefined });
    return answer;
  }
}

export const useFormFiles = (files: FormFiles) =>
  useSyncExternalStore(files.subscribe, files.snapshot, files.snapshot);
