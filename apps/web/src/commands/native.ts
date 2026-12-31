import { acceptsNative } from "./choices";
import { handleShortcut } from "./keyboard";
import { allCommands } from "./registry";
import { pressedIn } from "./window-parts";
import { parseShortcut, shortcutCode, shortcutId } from "./shortcuts";
import type { KeyCombo } from "./shortcuts";
export function commandBindings(place: "browser" | "page" = "page") {
  const bindings = new Map<string, KeyCombo & { code: string | undefined; release: boolean }>();
  for (const command of allCommands()) {
    if (!acceptsNative(command.id, place)) continue;
    const release =
      "press" in command || !!command.release || (!command.normalShortcut && !!command.focusAfter);
    for (const keys of command.shortcuts) {
      const combo = parseShortcut(keys);
      const same = bindings.get(shortcutId(keys));
      if (same) same.release ||= release;
      else bindings.set(shortcutId(keys), { ...combo, code: shortcutCode(combo.key), release });
    }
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
