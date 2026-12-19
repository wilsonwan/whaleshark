import type { DictationEnded } from "@whaleshark/protocol";
import type { Sessions } from "../sessions.ts";
import { cleanUpDeadline, type CleanUpResult } from "../title-queue.ts";
import { boundedAnswer, checkRevision, type Discard, type Revision } from "./revision.ts";

export interface CleanUpOptions {
  entries: readonly { term: string }[];
  writer: () => ReturnType<Sessions["dictationWriter"]>;
}

function checkedAnswer(
  text: string,
  raw: string,
  entries: CleanUpOptions["entries"],
  safe: (value: string) => boolean,
): Revision {
  const answer = boundedAnswer(raw);
  if (answer === undefined) return "too_long";
  if (!safe(answer)) return "invalid";
  const checked = checkRevision(text, entries, answer);
  if (typeof checked !== "string" && !safe(checked.revised)) return "invalid";
  return checked;
}

export class CleanUp {
  #options: CleanUpOptions;
  #controller = new AbortController();
  #counts: NonNullable<DictationEnded["cleanUp"]> = {
    revised: 0,
    unchanged: 0,
    discarded: 0,
    skipped: 0,
    failure: null,
  };
  #reasons: Partial<Record<Discard, number>> = {};
  pending = 0;

  constructor(options: CleanUpOptions) {
    this.#options = options;
    if (!options.writer()) this.#counts.failure = "No clean-up agent is available";
  }

  submit(
    text: string,
    sent: number,
    finishDeadline: number,
    now: () => number,
    done: (revision?: string) => void,
  ) {
    const { entries } = this.#options;
    const writer = this.#options.writer();
    const counts = this.#counts;
    if (!this.#controller.signal.aborted)
      counts.failure = writer ? null : "No clean-up agent is available";
    if (!writer || counts.failure) {
      counts.skipped++;
      return;
    }
    this.pending++;
    const complete = (result: CleanUpResult) => {
      this.pending--;
      if (result === "failed") {
        counts.failure = "The agent could not clean up the text";
        this.#controller.abort();
      }
      if (typeof result === "string") {
        counts.skipped++;
        return done();
      }
      const revision = checkedAnswer(text, result.answer, entries, writer.safe);
      if (now() >= cleanUpDeadline(sent, finishDeadline)) counts.skipped++;
      else if (typeof revision !== "string") {
        counts.revised++;
        return done(revision.revised);
      } else if (revision === "unchanged") counts.unchanged++;
      else {
        counts.discarded++;
        this.#reasons[revision] = (this.#reasons[revision] ?? 0) + 1;
      }
      done();
    };
    writer.submit(text, sent, this.#controller.signal, complete, finishDeadline);
  }

  end(log: (line: string) => void) {
    this.#controller.abort();
    const { revised, unchanged, discarded, skipped } = this.#counts;
    log(
      `Dictation clean-up ${JSON.stringify({ revised, unchanged, discarded, skipped, reasons: this.#reasons })}`,
    );
    return this.#counts;
  }
}
