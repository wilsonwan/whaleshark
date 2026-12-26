import {
  hideKeys,
  maxPromptNameLength,
  promptFits,
  promptOfSetting,
  promptSettingName,
  promptsFit,
  readPrompt,
  type PromptContent,
  type SavedPrompt,
} from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { ownKept } from "../saved-settings";
import { newKey } from "../sessions";

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export const inOrder = (prompts: readonly SavedPrompt[]): readonly SavedPrompt[] =>
  prompts.toSorted((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));

let known: readonly SavedPrompt[] | undefined;
const listeners = new Set<() => void>();

ownKept.onChange((name) => {
  if (name !== "" && promptOfSetting(name) === undefined) return;
  known = undefined;
  for (const listener of listeners) listener();
});

/** The person's saved prompts by name, from all their devices. */
export function savedPrompts(): readonly SavedPrompt[] {
  known ??= inOrder(
    ownKept.names().flatMap((name) => {
      const id = promptOfSetting(name);
      const content = id === undefined ? undefined : readPrompt(ownKept.get(name)?.value);
      return id !== undefined && content ? [{ id, ...content }] : [];
    }),
  );
  return known;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useSavedPrompts = () =>
  useSyncExternalStore(subscribe, savedPrompts, () => savedPrompts());

/** Keeps a new prompt, or a change of the one with `id`. Returns why it did not, or null. */
export function savePrompt({ name, text }: PromptContent, id = newKey()): string | null {
  const content = readPrompt({ name, text });
  if (!content) return "A saved prompt needs a name and a text.";
  if (hideKeys(content.name + "\n" + text) !== content.name + "\n" + text)
    return "This looks like it has a key in it. Take the key out to save the prompt.";
  if (!promptFits(content)) return "This text is too long for a saved prompt.";
  if (!promptsFit([...savedPrompts().filter((prompt) => prompt.id !== id), content]))
    return "There is no room for more saved prompts. Remove one first.";
  ownKept.change(promptSettingName(id), content);
  return null;
}

export function removePrompt(id: string) {
  ownKept.change(promptSettingName(id), null);
}

export function restorePrompt({ id, name, text }: SavedPrompt) {
  ownKept.change(promptSettingName(id), { name, text });
}

/** A name to begin with: the first sentence of the first line that has words, cut at a word. */
export function nameFor(text: string): string {
  const line = text
    .trim()
    .split(/\n|[.!?](?:\s|$)/u, 1)[0]!
    .trim();
  if (line.length <= 40) return line;
  const cut = line.slice(0, 41);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 0) || 40).slice(0, maxPromptNameLength);
}

type Offer = { text: string; opener: HTMLButtonElement };
let offered: Offer | null = null;
const offerListeners = new Set<() => void>();

/** Asks for the name of a new prompt with this text, or stops asking. */
export function offerPrompt(offer: Offer | null) {
  offered = offer;
  for (const listener of offerListeners) listener();
}

export const useOfferedPrompt = () =>
  useSyncExternalStore(
    (listener) => {
      offerListeners.add(listener);
      return () => {
        offerListeners.delete(listener);
      };
    },
    () => offered,
  );
