export function plainText(text: string): string {
  return text
    .replace(/\p{Cc}/gu, (character) => (character === "\n" ? character : "?"))
    .replace(
      /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu,
      (character) => `[U+${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}]`,
    );
}

export function oneLine(text: string): string {
  return plainText(text).replaceAll("\n", "?");
}

export const maxMessageLines = 5;
export const maxMessageLineCharacters = 300;

export function boundedMessage(stderr: string): string {
  const lines = plainText(stderr.replace(/\r\n?/g, "\n"))
    .split("\n")
    .filter((line) => line.trim() !== "");
  return lines
    .slice(-maxMessageLines)
    .map((line) => Array.from(line).slice(0, maxMessageLineCharacters).join(""))
    .join("\n");
}

export function lastLine(stderr: string): string {
  return boundedMessage(stderr).split("\n").at(-1) ?? "";
}
