const shortKeys: Record<string, string> = {
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  PageUp: "PgUp",
  PageDown: "PgDn",
};

/** What stands on each cap of a shortcut such as "Ctrl+Alt+PageUp". */
export const capsOf = (keys: string) => keys.split(/\+(?=.)/).map((key) => shortKeys[key] ?? key);
