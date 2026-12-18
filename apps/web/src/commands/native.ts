import { handleShortcut } from "./keyboard";
import { commands } from "./registry";
import { parseShortcut, shortcutCode } from "./shortcuts";
import type { KeyCombo } from "./shortcuts";
export function commandBindings() {
  return commands.flatMap((command) => {
    if (!command.shortcut) return [];
    const combo = parseShortcut(command.shortcut);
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
