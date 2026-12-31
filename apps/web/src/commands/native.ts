import { readBindings } from "../saved-settings";
import { canMeet, readRule } from "./conditions";
import { keysInPlace, sameKeys } from "./chosen-keys";
import { acceptsNative, refusal } from "./choices";
import { isFolderCommand } from "./folder-id";
import { handleShortcut } from "./keyboard";
import { commands } from "./registry";
import { pressedIn } from "./window-parts";
import { parseShortcut, shortcutCode, shortcutId } from "./shortcuts";
import type { KeyCombo } from "./shortcuts";
export function commandBindings(place: "browser" | "page" = "page") {
  const bindings = new Map<string, KeyCombo & { code: string | undefined; release: boolean }>();
  function register(keys: string, release: boolean) {
    const combo = parseShortcut(keys);
    const id = shortcutId(keys);
    const same = bindings.get(id);
    if (same) same.release ||= release;
    else bindings.set(id, { ...combo, code: shortcutCode(combo.key), release });
  }
  const choices = readBindings();
  for (const command of commands) {
    if (!acceptsNative(command.id, place)) continue;
    const release =
      "press" in command || !!command.release || (!command.normalShortcut && !!command.focusAfter);
    for (const { keys, when } of keysInPlace(command.id, choices, command.normalShortcut)) {
      if (command.shortcuts.some((key) => sameKeys(key, keys)) && canMeet(false, when, "inPreview"))
        register(keys, release);
    }
  }
  for (const [slot, binding] of Object.entries(choices)) {
    if (!isFolderCommand(slot) || !binding) continue;
    const keys = typeof binding === "string" ? binding : binding.keys;
    if (
      !refusal(keys) &&
      (typeof binding === "string" ||
        (readRule(binding.when) && canMeet(false, binding.when, "inPreview")))
    )
      register(keys, true);
  }
  return [...bindings.values()];
}
/** Runs what a key pressed in a web page is for. The page lies in `place`. */
export function nativeCommand(combo: KeyCombo & { code?: string }, place?: Element | null) {
  const event = new KeyboardEvent("keydown", {
    key: combo.key,
    code: combo.code,
    ctrlKey: combo.ctrl,
    altKey: combo.alt,
    shiftKey: combo.shift,
  });
  pressedIn(place ?? null, () => handleShortcut(event));
}
