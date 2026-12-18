/**
 * Text fit for a dictation message or a log line: every character outside printable ASCII becomes
 * `?`, and it is cut to `max` characters, so that its encoded size is bounded.
 */
export function messageText(text: string, max: number): string {
  let shown = "";
  let count = 0;
  for (const character of text) {
    if (count === max) break;
    shown += /^[\x20-\x7e]$/.test(character) ? character : "?";
    count++;
  }
  return shown;
}
