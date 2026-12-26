/*
  Keyboard shortcuts, written as they are shown, such as "Ctrl+Alt+B". A shortcut matches
  the key's character. When the key gives no plain character, as a dead key or a non-Latin
  layout does, it matches the key's position on a US layout instead.
*/

export interface KeyCombo {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** The key, lowercase. */
  key: string;
}

const modifiers = new Set(["ctrl", "alt", "shift"]);

const namedKeys: Record<string, string> = {
  up: "arrowup",
  down: "arrowdown",
  space: " ",
  left: "arrowleft",
  right: "arrowright",
};

export function parseShortcut(shortcut: string): KeyCombo {
  const parts = shortcut.split("+");
  if (shortcut === "+" || shortcut.endsWith("++")) parts.pop();
  const written = (parts.at(-1) === "" ? "+" : parts.at(-1)!).toLowerCase();
  const key = namedKeys[written] ?? written;
  const held = new Set(parts.slice(0, -1).map((part) => part.toLowerCase()));
  for (const part of held) {
    if (!modifiers.has(part)) throw new Error(`Unknown modifier in ${shortcut}`);
  }
  if (!key) throw new Error(`No key in ${shortcut}`);
  return { ctrl: held.has("ctrl"), alt: held.has("alt"), shift: held.has("shift"), key };
}

const codeKeys: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Space: " ",
};

export function shortcutCode(key: string) {
  if (/^[a-z]$/.test(key)) return "Key" + key.toUpperCase();
  if (/^\d$/.test(key)) return "Digit" + key;
  return Object.keys(codeKeys).find((code) => codeKeys[code] === key);
}

function codeKey(code: string): string | undefined {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return codeKeys[code];
}

/** The key an event stands for, lowercase. */
export function eventKey(event: Pick<KeyboardEvent, "key" | "code">): string | undefined {
  if (event.code === "Backquote" && event.key === "~") return "`";
  if (event.key.length === 1 && /^[\x20-\x7e]$/.test(event.key)) return event.key.toLowerCase();
  return codeKey(event.code) ?? event.key.toLowerCase();
}

export type KeyEventLike = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
> &
  Partial<Pick<KeyboardEvent, "getModifierState">>;

export function matchesShortcut(event: KeyEventLike, shortcut: string): boolean {
  const combo = parseShortcut(shortcut);
  return (
    event.ctrlKey === combo.ctrl &&
    event.altKey === combo.alt &&
    event.shiftKey === combo.shift &&
    !event.metaKey &&
    eventKey(event) === combo.key
  );
}

/** The event without Shift, on a keyboard that has the sign it gives only together with Shift. */
export function withoutShift(event: KeyEventLike): KeyEventLike | undefined {
  if (!event.shiftKey || !/^[!-/:-@[-`{-~]$/.test(event.key) || eventKey(event) !== event.key)
    return undefined;
  const { key, code, ctrlKey, altKey, metaKey } = event;
  return { key, code, ctrlKey, altKey, metaKey, shiftKey: false };
}

/** The same shortcut, however it is written. */
export function shortcutId(shortcut: string) {
  const { ctrl, alt, shift, key } = parseShortcut(shortcut);
  return [ctrl && "ctrl", alt && "alt", shift && "shift", key].filter(Boolean).join("+");
}
