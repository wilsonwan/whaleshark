import { codePointName, hiddenRanges } from "../ui/Revealed";

const namedControls: Readonly<Record<number, string>> = { 9: "\\t", 10: "\\n", 13: "\\r" };

const isControl = (code: number) => code < 0x20 || (code >= 0x7f && code <= 0x9f);

const isHidden = (code: number) => hiddenRanges.some(([low, high]) => code >= low && code <= high);

function controlCode(code: number): string {
  return (
    namedControls[code] ??
    (code < 0x80
      ? `\\x${code.toString(16).padStart(2, "0")}`
      : `\\u${code.toString(16).padStart(4, "0")}`)
  );
}

/** The text with each control character written as a visible code: `\n`, `\x1b`, `\u0085`. */
export function showControls(text: string): string {
  let shown = "";
  for (const character of text) {
    const code = character.codePointAt(0)!;
    shown += isControl(code) ? controlCode(code) : character;
  }
  return shown;
}

/**
  The text for places that hold plain text, such as a name or a tooltip: control characters as
  visible codes, and bidirectional and zero-width characters as their code points, such as `U+202E`.
*/
export function plainText(text: string): string {
  let shown = "";
  for (const character of showControls(text)) {
    shown += isHidden(character.codePointAt(0)!) ? `[${codePointName(character)}]` : character;
  }
  return shown;
}

/** A path split into its last part and the folder before it, which is empty for a top-level file. */
export function splitPath(path: string): { name: string; folder: string } {
  const slash = path.lastIndexOf("/");
  return slash === -1
    ? { name: path, folder: "" }
    : { name: path.slice(slash + 1), folder: path.slice(0, slash) };
}
