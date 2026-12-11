/** Writes one event to stderr, which the user service sends to the journal. */
export function log(message: string): void {
  process.stderr.write(`${message}\n`);
}

/**
 * Quotes text from a peer for a log line or a message: it is cut to `max` characters, counted as
 * code points, with `...` after the closing quote when it was cut, and every character outside
 * printable ASCII is escaped as `\uXXXX`, so that it can neither start a new line nor hide itself.
 */
export function quote(text: string, max = 100): string {
  let shown = "";
  let count = 0;
  let cut = false;
  for (const character of text) {
    if (count === max) {
      cut = true;
      break;
    }
    shown += character;
    count++;
  }
  const escaped = shown.replace(/[^\x20-\x7e]|["\\]/g, (unit) =>
    unit === '"' || unit === "\\"
      ? `\\${unit}`
      : `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `"${escaped}"${cut ? "..." : ""}`;
}
