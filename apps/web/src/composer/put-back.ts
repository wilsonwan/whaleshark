import type { Attachment } from "@whaleshark/protocol";
import { newKey } from "../sessions";
import { hasOriginal, readyFiles, sentAgain, type Draft, type Replaced } from "./drafts";

export interface SentWords {
  text: string;
  attachments?: readonly Attachment[];
}

const lines = (...texts: string[]) => texts.filter(Boolean).join("\n");

/** Puts the words and files of a sent message back into the box, above what is written there. */
export function putBack(
  draft: Draft,
  { text, attachments }: SentWords,
  item: string,
  back?: { previous?: string },
) {
  const restoration = newKey();
  const { text: written, chips, uncertainRemoval } = draft.read();
  const existing = new Set(readyFiles(chips).map((file) => file.id));
  draft.update({
    uncertainRemoval,
    text: lines(text, written),
    ...(back
      ? { restored: { item, text, restoration, ...back } }
      : { replaces: { item, text, restoration } }),
    chips: [
      ...sentAgain(
        restoration,
        attachments?.filter((file) => !existing.has(file.id)),
      ),
      ...chips,
    ],
    failure: null,
  });
}

/** Takes what `putBack` put there out again, unless the person changed the words. */
export function takeOut(
  draft: Draft,
  { text: words, restoration }: Pick<Replaced, "text" | "restoration">,
) {
  const { text, chips, uncertainRemoval } = draft.read();
  if ((words || !restoration) && !hasOriginal(text, words)) return;
  draft.update({
    uncertainRemoval,
    text: words ? text.slice(words.length + 1) : text,
    chips: chips.filter(
      (chip) =>
        chip.state !== "ready" ||
        !chip.again ||
        (restoration && chip.file.restoredBy !== restoration),
    ),
  });
}

/** Edits a sent message: the next message takes its place. */
export function editSent(draft: Draft, item: string, message: SentWords) {
  stopEditingSent(draft);
  putBack(draft, message, item);
}

export function stopEditingSent(draft: Draft) {
  const { replaces } = draft.read();
  if (!replaces) return;
  if (!replaces.changed) takeOut(draft, replaces);
  draft.update({ replaces: undefined, failure: null });
}
