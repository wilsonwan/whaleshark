import { errorCode } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { sendFile } from "../composer";
import { mayHaveArrived, type MissionError, type Missions, type SessionSource } from "../sessions";
import { begin } from "../update";
import type { Chosen, NotAdded } from "./chosen-files";
import { planAdding, type PlannedFile } from "./library-plan";
import { libraryOf, onePerProject, withEntry } from "./library-store";
import { nameOf } from "./library-view";
import { fileCount } from "./library-words";

/** What to do with files that the project has already. */
export type Answer = "replace" | "others" | "cancel";

export type AddingStep =
  | { kind: "idle" }
  /** Looks through what was chosen, and compares it with what is there. */
  | { kind: "comparing" }
  | { kind: "retry"; message: string; total: number }
  | { kind: "asking"; taken: readonly string[]; hasOthers: boolean }
  /** `at` is the number of the file under way, from 1. */
  | { kind: "sending"; at: number; total: number; name: string }
  /** The connection went away. */
  | { kind: "paused"; added: number; total: number };

export interface AddingReport {
  /** Words for a whole choice, such as a limit. */
  refusals: readonly string[];
  notAdded: readonly NotAdded[];
  leftOut: number;
  /** How many files the choices had that it tells of. */
  total: number;
  /** How many of them were not added. */
  missing: number;
}

export interface AddingState {
  step: AddingStep;
  /** What was not added, until the person dismisses it. */
  report: AddingReport | undefined;
  /** What a screen reader hears at the end. */
  said: string;
}

interface Destination {
  source: SessionSource;
  /** The path of the folder it goes into, empty for all files. */
  folder: string;
  /** Whether single files are pinned as well. */
  pins?: boolean;
}

export interface Choice extends Destination {
  chosen: (signal: AbortSignal) => Chosen | Promise<Chosen>;
}

interface Sent extends PlannedFile {
  /** The upload that is finished. */
  attachment?: string;
}

interface Retry extends Destination {
  files: Sent[];
  total: number;
}

type End = "added" | "skipped" | "lost" | { reason: string; all: boolean };

const endsAll: readonly string[] = [
  errorCode.limitReached,
  errorCode.storageFull,
  errorCode.sessionArchived,
  errorCode.unknownMethod,
];

const refuse = (reason: string, code?: string): End => ({
  reason,
  all: code !== undefined && endsAll.includes(code),
});

const updating = "Whaleshark will restart to finish updating.";

/** Adds what the person chooses to the files of one project, one choice after the other. */
export class Adder {
  readonly #store: Missions;
  readonly #id: string;
  readonly #listeners = new Set<() => void>();
  readonly #waiting: (Choice | Retry)[] = [];
  readonly #failed = new Map<NotAdded, { destination: Destination; file: Sent }>();
  #state: AddingState = { step: { kind: "idle" }, report: undefined, said: "" };
  #stop = new AbortController();
  #isRunning = false;
  /** How many files to count in the report, and whether it already counts them. */
  #reportSize = 0;
  #isCounted = false;
  /** Ends the wait for the person: for the answer to the question, or for Go on. */
  #reply: ((answer: Answer) => void) | undefined;

  constructor(store: Missions, id: string) {
    this.#store = store;
    this.#id = id;
  }

  snapshot = () => this.#state;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  add(choice: Choice) {
    this.#waiting.push(choice);
    if (!this.#isRunning) void this.#run();
  }

  /** Ends the choice that is under way. What was added stays. */
  stop = () => {
    this.#stop.abort();
    this.#reply?.("cancel");
  };

  answer = (answer: Answer) => this.#reply?.(answer);

  goOn = () => this.#reply?.("replace");

  dismissReport = () => {
    this.#failed.clear();
    this.#publish({ report: undefined });
  };

  get canRetry() {
    return this.#failed.size > 0;
  }

  retry = () => {
    const { report } = this.#state;
    if (!report || this.#isRunning || !this.canRetry) return;
    const groups = new Map<Destination, Sent[]>();
    for (const { destination, file } of this.#failed.values()) {
      const files = groups.get(destination) ?? [];
      files.push(file);
      groups.set(destination, files);
    }
    for (const [destination, files] of groups)
      this.#waiting.push({ ...destination, files, total: report.total });
    const notAdded = report.notAdded.filter((item) => !this.#failed.has(item));
    const missing = report.missing - this.#failed.size;
    this.#failed.clear();
    this.#publish({
      report:
        notAdded.length || report.refusals.length || report.leftOut
          ? { ...report, notAdded, missing }
          : undefined,
    });
    void this.#run();
  };

  spoken = () => this.#publish({ said: "" });

  #publish(change: Partial<AddingState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  #report({
    refusals = [],
    notAdded = [],
    leftOut = 0,
    missing = notAdded.length,
  }: Partial<Omit<AddingReport, "total">>) {
    if (!refusals.length && !notAdded.length && !leftOut) return;
    const before = this.#state.report;
    const isCounted = before !== undefined && this.#isCounted;
    this.#isCounted = true;
    this.#publish({
      report: {
        refusals: [...(before?.refusals ?? []), ...refusals],
        notAdded: [...(before?.notAdded ?? []), ...notAdded],
        leftOut: (before?.leftOut ?? 0) + leftOut,
        total: (before?.total ?? 0) + (isCounted ? 0 : this.#reportSize),
        missing: (before?.missing ?? 0) + missing,
      },
    });
  }

  #reportFailedFiles(destination: Destination, files: readonly Sent[], reason: string) {
    const notAdded = files.map((file) => {
      const problem = { path: file.path, reason };
      this.#failed.set(problem, { destination, file });
      return problem;
    });
    this.#report({ notAdded });
  }

  async #run() {
    this.#isRunning = true;
    let added = 0;
    for (let choice = this.#waiting.shift(); choice; choice = this.#waiting.shift()) {
      this.#stop = new AbortController();
      this.#publish({ step: { kind: "comparing" }, said: "" });
      added += await this.#addChoice(choice, this.#stop.signal);
    }
    this.#isRunning = false;
    this.#publish({ step: { kind: "idle" }, said: added ? `Added ${fileCount(added)}.` : "" });
  }

  /** Shows a step that waits for the person. */
  async #ask(step: AddingStep): Promise<Answer> {
    const answer = await new Promise<Answer>((resolve) => {
      this.#reply = resolve;
      this.#publish({ step });
    });
    this.#reply = undefined;
    return answer;
  }

  /** Gives how many files were added. */
  async #addChoice(choice: Choice | Retry, signal: AbortSignal): Promise<number> {
    const isRetry = "files" in choice;
    const {
      files: chosen,
      notAdded,
      leftOut,
    } = isRetry ? { files: choice.files, notAdded: [], leftOut: 0 } : await choice.chosen(signal);
    if (signal.aborted) return 0;
    const size = chosen.length + notAdded.length;
    this.#reportSize = isRetry ? choice.total : size;
    this.#isCounted = isRetry;
    const list = await this.#latest(chosen.length, size, signal);
    if (!list) return 0;
    const plan = planAdding(list, isRetry ? "" : choice.folder, chosen);
    if (isRetry && plan.refusal) {
      this.#reportFailedFiles(choice, choice.files, plan.refusal);
      return 0;
    }
    if (plan.refusal) {
      this.#report({
        refusals: [`Nothing was added. ${plan.refusal}`],
        notAdded,
        leftOut,
        missing: size,
      });
      return 0;
    }
    this.#report({ notAdded: [...notAdded, ...plan.notAdded], leftOut });
    if (!chosen.length && !notAdded.length && !leftOut)
      this.#report({ refusals: ["There are no files in what you chose."] });

    const taken = plan.files.filter(({ isTaken }) => isTaken);
    const others = plan.files.filter(({ isTaken }) => !isTaken);
    const answer = taken.length
      ? await this.#ask({
          kind: "asking",
          taken: taken.map(({ path }) => path),
          hasOthers: others.length > 0,
        })
      : "replace";
    if (answer === "cancel") return 0;
    return this.#send(choice, answer === "others" ? others : plan.files, signal);
  }

  /** The list to compare with, or undefined when the person stops or dismisses the choice. */
  async #latest(ready: number, total: number, signal: AbortSignal) {
    const library = libraryOf(this.#store, this.#id);
    for (;;) {
      try {
        const list = await library.latest();
        return signal.aborted ? undefined : list;
      } catch (problem) {
        if (signal.aborted) return undefined;
        const { message, code } = problem as MissionError;
        const answer = await this.#ask(
          code === "lost"
            ? { kind: "paused", added: 0, total: ready }
            : { kind: "retry", message, total },
        );
        if (answer === "cancel") {
          library.dismissFailure(problem);
          return undefined;
        }
        this.#publish({ step: { kind: "comparing" } });
      }
    }
  }

  async #send(
    { source, folder, pins }: Destination,
    files: readonly Sent[],
    signal: AbortSignal,
  ): Promise<number> {
    const destination = { source, folder, pins };
    let added = 0;
    let finished = begin("upload");
    const waiting = [...files];
    const isRestarting = () => {
      if (!finished) this.#report({ refusals: [updating], missing: waiting.length });
      return !finished;
    };
    if (isRestarting()) return 0;
    while (waiting.length && !signal.aborted) {
      const [file] = waiting;
      const at = files.length - waiting.length + 1;
      this.#publish({
        step: { kind: "sending", at, total: files.length, name: nameOf(file!.path) },
      });
      const end = await this.#sendOne(destination, file!, signal);
      if (end === "added") added++;
      if (end === "lost" && !signal.aborted) {
        finished?.();
        finished = undefined;
        if ((await this.#ask({ kind: "paused", added, total: files.length })) === "cancel") break;
        finished = begin("upload");
        if (isRestarting()) break;
        continue;
      }
      if (typeof end === "object") {
        this.#reportFailedFiles(destination, end.all ? waiting : [file!], end.reason);
        if (end.all) break;
      }
      waiting.shift();
    }
    finished?.();
    return added;
  }

  async #sendOne(choice: Destination, sent: Sent, signal: AbortSignal): Promise<End> {
    const { source, folder, pins } = choice;
    const { path, file, isFromFolder, isTaken } = sent;
    for (let isAgain = false; ; isAgain = true) {
      const before = this.#store.snapshot().connection;
      if (before === undefined) return "lost";
      if (sent.attachment === undefined) {
        const upload = await sendFile(source, { name: nameOf(path), file }, signal, true);
        if (signal.aborted) return "skipped";
        if (!upload.ok) {
          const { failure } = upload;
          const isLost = this.#store.snapshot().connection !== before || mayHaveArrived(failure);
          return isLost ? "lost" : refuse(failure.message, failure.code);
        }
        sent.attachment = upload.value.id;
      }
      try {
        const { entry } = await this.#store.call("missions.libraryAdd", {
          id: this.#id,
          attachment: sent.attachment,
          path,
          ...(isTaken && { replace: true }),
          ...(isFromFolder && !folder && { fromFolder: true }),
        });
        if (!entry) {
          this.#report({ leftOut: 1 });
          return "skipped";
        }
        libraryOf(this.#store, this.#id).apply(withEntry(entry));
        if (pins && !isFromFolder && !entry.pinned) await this.#pin(entry.id, path);
        return "added";
      } catch (problem) {
        const { message, code } = problem as MissionError;
        if (code === "lost") return "lost";
        if (code !== errorCode.notFound || isAgain) return refuse(message, code);
        sent.attachment = undefined;
      }
    }
  }

  async #pin(entry: string, path: string) {
    try {
      const pinned = await this.#store.call("missions.libraryPin", {
        id: this.#id,
        entry,
        pinned: true,
      });
      libraryOf(this.#store, this.#id).apply(withEntry(pinned.entry));
    } catch (problem) {
      const reason = `It was added, but not pinned. ${(problem as Error).message}`;
      this.#report({ notAdded: [{ path, reason }], missing: 0 });
    }
  }
}

export const adderOf = onePerProject((store, id) => new Adder(store, id));

export function useAdder(store: Missions, id: string): AddingState & { adder: Adder } {
  const adder = adderOf(store, id);
  return { ...useSyncExternalStore(adder.subscribe, adder.snapshot, adder.snapshot), adder };
}
