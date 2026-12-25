import type { Attachment } from "@whaleshark/protocol";
import { sentAgain, type Draft } from "./drafts";

export interface SentWords {
  text: string;
  attachments?: readonly Attachment[];
}

const lines = (...texts: string[]) => texts.filter(Boolean).join("\n");

/** Puts the words and files of a sent message back into the box, above what is written there. */
export function putBack(draft: Draft, { text, attachments }: SentWords) {
  const { text: written, chips } = draft.read();
  draft.update({
    text: lines(text, written),
    chips: [...sentAgain(attachments), ...chips],
    failure: null,
  });
}

/** Takes what `putBack` put there out again, unless the person changed the words. */
export function takeOut(draft: Draft, words: string) {
  const { text, chips } = draft.read();
  if (text !== words && !text.startsWith(words + "\n")) return;
  draft.update({
    text: words ? text.slice(words.length + 1) : text,
    chips: chips.filter((chip) => chip.state !== "ready" || !chip.again),
  });
}

/** Edits a sent message: the next message takes its place. */
export function editSent(draft: Draft, item: string, message: SentWords) {
  stopEditingSent(draft);
  putBack(draft, message);
  draft.update({ replaces: { item, text: message.text } });
}

export function stopEditingSent(draft: Draft) {
  const { replaces } = draft.read();
  if (!replaces) return;
  takeOut(draft, replaces.text);
  draft.update({ replaces: undefined, failure: null });
}
