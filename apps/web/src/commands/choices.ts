import { canMeet } from "./conditions";
import { isFolderCommand } from "./folder-id";
import { eventKey, parseShortcut, withoutShift, type KeyEventLike } from "./shortcuts";

export const placeIds = Array.from({ length: 9 }, (_, index) => `session.place${index + 1}`);

export const isPlace = (id: string) => placeIds.includes(id);

export const goesToSession = (id: string) =>
  isPlace(id) || ["session.next", "session.previous", "session.recent"].includes(id);

const terminalOnly = ["terminal.next", "terminal.previous"];
const inTerminal = [
  ...terminalOnly,
  "layout.bottom",
  "layout.tools",
  "tools.reopen",
  "layout.thread",
  "settings.open",
  "files.show",
  "files.search",
  "git.show",
  "terminal.new",
  "terminal.close",
  ...placeIds,
  "session.next",
  "session.previous",
];
const opensForge = ["forge.open", "forge.pullRequests", "forge.issues", "forge.runs"];

/** Whether the command acts on what the Forge shows, so that its keys count only there. */
export const actsInForge = (id: string) => id.startsWith("forge.") && !opensForge.includes(id);

export function acceptsFocus(id: string, terminal: boolean) {
  return terminal ? inTerminal.includes(id) || isFolderCommand(id) : !terminalOnly.includes(id);
}

export const browserKeys = [
  { keys: "Alt+Left", name: "Back in browser", action: "back" },
  { keys: "Alt+Right", name: "Forward in browser", action: "forward" },
  { keys: "F5", name: "Reload browser", action: "reload" },
  { keys: "Ctrl+R", name: "Reload browser", action: "reload" },
  { keys: "Ctrl+L", name: "Browser address", action: "address" },
  { keys: "Ctrl+F", name: "Find on page", action: "find" },
] as const;

export function acceptsNative(id: string, place: "browser" | "page") {
  return (
    acceptsFocus(id, false) && !actsInForge(id) && (place === "page" || !id.startsWith("history."))
  );
}

export function overlap(a: string, b: string, left?: string, right?: string) {
  return [true, false].some(
    (terminal) =>
      acceptsFocus(a, terminal) && acceptsFocus(b, terminal) && canMeet(terminal, left, right),
  );
}

const labels: Record<string, string> = {
  arrowleft: "Left",
  arrowright: "Right",
  arrowup: "Up",
  arrowdown: "Down",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  insert: "Insert",
  delete: "Delete",
  backspace: "Backspace",
  " ": "Space",
  enter: "Enter",
  tab: "Tab",
};

export function recordedKeys(
  event: KeyEventLike,
  inUse: readonly string[] = [],
): string | undefined {
  const keys = writtenKeys(event);
  const plain = withoutShift(event);
  if (!keys || !plain || inUse.includes(keys)) return keys;
  const fallback = writtenKeys(plain);
  return fallback && inUse.includes(fallback) ? fallback : keys;
}

function writtenKeys(event: KeyEventLike) {
  const key = eventKey(event);
  if (!key || ["control", "alt", "shift", "meta", "altgraph"].includes(key)) return;
  const label = Object.hasOwn(labels, key) ? labels[key] : key.toUpperCase();
  return [
    event.metaKey && "Meta",
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    label,
  ]
    .filter(Boolean)
    .join("+");
}

/** The keys with Enter and Tab that a command can have, which no message box takes from it. */
const notForWriting = ["Ctrl+Shift+Enter", "Ctrl+Alt+Enter", "Ctrl+Tab", "Ctrl+Shift+Tab"];

const reserved = new Set([
  "Alt+F4",
  "Alt+Tab",
  "Alt+Shift+Tab",
  "Alt+Space",
  "Ctrl+Alt+Delete",
  "Ctrl+Shift+Escape",
  "Ctrl+W",
  "Ctrl+Q",
  "Ctrl+Shift+W",
  "Ctrl+F4",
  "Ctrl+0",
  "Ctrl++",
  "Ctrl+Shift++",
  "Ctrl+Shift+=",
  "Ctrl+=",
  "Ctrl+-",
  "Ctrl+Shift+I",
  "F2",
  "Shift+F10",
  "F11",
  "F12",
]);

export function refusal(keys: string, event?: KeyEventLike) {
  if (event?.getModifierState?.("AltGraph")) return "Keep AltGr for writing.";
  if (keys.startsWith("Meta+") || reserved.has(keys))
    return "This shortcut is reserved by the system or the app.";
  if (
    !/^(Ctrl\+)?(Alt\+)?(Shift\+)?([!-~]|F([1-9]|1\d|2[0-4])|Left|Right|Up|Down|PageUp|PageDown|Home|End|Insert|Delete|Backspace|Space|Enter|Tab)$/.test(
      keys,
    )
  )
    return "Choose a different key. This one isn’t supported.";
  const { ctrl, alt, key } = parseShortcut(keys);
  if (
    (!ctrl && !alt && !/^f\d+$/.test(key)) ||
    (ctrl &&
      !alt &&
      [
        "a",
        "c",
        "v",
        "x",
        "z",
        "y",
        "insert",
        "arrowleft",
        "arrowright",
        "arrowup",
        "arrowdown",
        "delete",
        "home",
        "end",
      ].includes(key)) ||
    (["enter", "tab", " ", "backspace"].includes(key) && !notForWriting.includes(keys)) ||
    keys === "Alt+Up"
  )
    return "Keep this key for writing. Try another shortcut.";
}
