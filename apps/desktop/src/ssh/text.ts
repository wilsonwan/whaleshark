/** Control characters other than the line break become `?`. */
export function plainText(text: string): string {
  return text.replace(/[\p{Cc}]/gu, (character) => (character === "\n" ? character : "?"));
}

export const maxMessageLines = 5;
export const maxMessageLineCharacters = 300;

/**
  The last lines of what `ssh` printed, for people: at most 5 lines, each cut to 300 characters,
  blank lines dropped, control characters other than the line break replaced by `?`.
*/
export function boundedMessage(stderr: string): string {
  const lines = plainText(stderr.replace(/\r\n?/g, "\n"))
    .split("\n")
    .filter((line) => line.trim() !== "");
  return lines
    .slice(-maxMessageLines)
    .map((line) => Array.from(line).slice(0, maxMessageLineCharacters).join(""))
    .join("\n");
}

/** The last non-blank line, cut and cleaned like a line of `boundedMessage`. */
export function lastLine(stderr: string): string {
  return boundedMessage(stderr).split("\n").at(-1) ?? "";
}
