import { acceptsNative } from "./choices";
import { handleShortcut } from "./keyboard";
import { commands } from "./registry";
import { parseShortcut, shortcutCode } from "./shortcuts";
import type { KeyCombo } from "./shortcuts";
export function commandBindings(place: "browser" | "page" = "page") {
  return commands.flatMap((command) => {
    const keys = command.shortcut;
    if (!keys || !acceptsNative(command.id, place)) return [];
    const combo = parseShortcut(keys);
    return [{ ...combo, code: shortcutCode(combo.key), release: "press" in command }];
  });
}
export function nativeCommand(combo: KeyCombo & { code?: string }) {
  handleShortcut(
    new KeyboardEvent("keydown", {
      key: combo.key,
      code: combo.code,
      ctrlKey: combo.ctrl,
      altKey: combo.alt,
      shiftKey: combo.shift,
    }),
  );
}
