import type { Attachment } from "@whaleshark/protocol";
import { newKey } from "../sessions";
import { hasOriginal, readyFiles, sentAgain, type Draft, type Replaced } from "./drafts";
import { pickedCommand } from "./excerpts";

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
  const { text: written, chips, uncertainRemoval, command, replaces, restored } = draft.read();
  const message = {
    item,
    text,
    restoration,
    command: command ?? (back ? replaces : restored)?.command,
  };
  const existing = new Set(readyFiles(chips).map((file) => file.id));
  draft.update({
    uncertainRemoval,
    text: lines(text, written),
    command: text ? undefined : command,
    ...(back ? { restored: { ...message, ...back } } : { replaces: message }),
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
export function takeOut(draft: Draft, message: Replaced) {
  const { text: words, restoration } = message;
  const { text, chips, uncertainRemoval, replaces, restored, command } = draft.read();
  const other = message === replaces ? restored : replaces;
  const offset = message.offset ?? 0;
  if ((words || !restoration) && !hasOriginal(text.slice(offset), words)) return;
  const end = offset + words.length;
  const remaining = !words
    ? text
    : end === text.length
      ? text.slice(0, Math.max(0, offset - 1))
      : text.slice(0, offset) + text.slice(end + 1);
  draft.update({
    uncertainRemoval,
    ...(message === replaces ? { replaces: undefined } : { restored: undefined }),
    text: remaining,
    command: pickedCommand(remaining, command ?? (other?.text ? undefined : message.command)),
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
