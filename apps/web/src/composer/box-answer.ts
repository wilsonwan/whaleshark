import { maxWrittenLength } from "@whaleshark/protocol";
import { type Chip, type Draft, readyFiles } from "./drafts";
import { withExcerpts, withNotes } from "./excerpts";
import { tooLong } from "./length";

export interface WrittenAnswer {
  written: string | null;
  attachments: ReturnType<typeof readyFiles>;
}

/** Answers the question that a session waits with, with what stands in its message box. */
export interface BoxAnswer {
  /** Whether an answer is on its way, from the box or from a card. */
  isBusy: boolean;
  takes: (chips: readonly Chip[]) => boolean;
  /**
   * Returns why the answer was not taken, or null. `taken` runs before anything else hears that it
   * was. Refuses once the question has ended.
   */
  send: (answer: WrittenAnswer, taken: () => void) => Promise<string | null>;
}

/**
 * Sends what is in the box as the answer, with `words` as its trimmed text. All of it stays there,
 * and the box is locked, until the answer was taken. Returns whether it was.
 */
export async function answerFromBox(draft: Draft, words: string, answer: BoxAnswer) {
  const { text, chips, excerpts } = draft.read();
  const attachments = readyFiles(chips);
  const added = withNotes(excerpts, attachments);
  const problem = tooLong(words, added, undefined, maxWrittenLength);
  if (problem) {
    draft.update({ failure: problem });
    return false;
  }
  draft.update({ taking: "send", failure: null });
  const written = withExcerpts(added, words) || null;
  const failure = await answer.send({ written, attachments }, () => {
    const now = draft.read();
    draft.update({
      text: now.text === text ? "" : now.text,
      excerpts: now.excerpts.filter((excerpt) => !excerpts.includes(excerpt)),
      chips: now.chips.filter((chip) => !chips.includes(chip)),
      restored: undefined,
      taking: null,
    });
  });
  if (failure !== null) draft.update({ taking: null, failure });
  return failure === null;
}
