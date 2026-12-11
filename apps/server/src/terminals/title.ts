import { maxTerminalTitleLength } from "@whaleshark/protocol";

/**
 * A title a program set, as a terminal shows it: without control and bidirectional formatting
 * characters, cut to 200 characters, or null when nothing is left.
 */
export function terminalTitle(text: string): string | null {
  let title = "";
  let count = 0;
  for (const character of text) {
    if (hidden(character.codePointAt(0) as number)) continue;
    title += character;
    if (++count === maxTerminalTitleLength) break;
  }
  return count === 0 ? null : title;
}

/** C0 and C1 controls, DEL, and the bidirectional marks, embeddings, overrides and isolates. */
function hidden(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}
