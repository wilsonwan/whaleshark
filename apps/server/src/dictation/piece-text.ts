import { maxPieceTextLength } from "@whaleshark/protocol";

/** Cuts `text` to `max` characters, counted as code points. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = "";
  let count = 0;
  for (const character of text) {
    if (count === max) break;
    cut += character;
    count++;
  }
  return cut;
}

/**
 * The text of a piece, from the engine's text: spaces at both ends trimmed, every run of white
 * space joined into one space, and cut at 4,000 characters. It is empty when the piece has no
 * text, and then no event is sent and the piece has no number.
 */
export function pieceText(text: string, correct?: (text: string) => string): string {
  const joined = text.replace(/\s+/gu, " ").trim();
  return cutText(correct ? correct(joined) : joined, maxPieceTextLength);
}

const hesitation =
  /(?<![\p{L}\p{M}\p{N}_'’/@#-])(?<![\p{L}\p{N}_]\.)u[mh](?![\p{L}\p{M}\p{N}_'’/-]|\.[\p{L}\p{N}_])[,;:…]*([.!?]*)(\s*)/giu;

const englishWords =
  /(?<![\p{L}\p{M}\p{N}_])(?:the|this|that|these|those|we|you|your|they|and|then|please|should|would|could|think|need|want|have|with|from|for|now|again|hello|world)(?![\p{L}\p{M}\p{N}_])/gu;

export function withoutFillers(text: string, language: string | undefined): string {
  if (language)
    return /^(?:en(?:[-_]|$)|eng$|english$)/iu.test(language) ? removeEnglishFillers(text) : text;
  return text
    .split(/(?<=[.!?])(\s+)/u)
    .map((sentence) => {
      const clues = new Set(sentence.toLowerCase().match(englishWords));
      return clues.size >= 2 ? removeEnglishFillers(sentence) : sentence;
    })
    .join("");
}

function removeEnglishFillers(text: string): string {
  let kept = "";
  let start = 0;
  for (const match of text.matchAll(hesitation)) {
    kept += text.slice(start, match.index);
    start = match.index + match[0].length;
    const pair = kept.slice(-1) + (text[start] ?? "");
    if (["()", "[]", "“”"].includes(pair) && !/[\p{L}\p{N}_].$/u.test(kept)) {
      kept = kept.slice(0, -1);
      start++;
      if (kept.endsWith(" ") && text[start] === " ") start++;
    } else if (match[1] && /[^.!?\s"\p{Pi}\p{Ps}]\s*$/u.test(kept)) {
      kept = kept.trimEnd().replace(/[,;:]+$/u, "") + match[1];
    }
    if (match[2] && /[^\s"\p{Pi}\p{Ps}]$/u.test(kept)) kept += " ";
    if (/^[,;:!?]/u.test(text[start] ?? "")) kept = kept.trimEnd();
  }
  if (!start) return text;
  if (start === text.length) kept = kept.trimEnd().replace(/[,;:]+$/u, "");
  else kept += text.slice(start);
  return /[\p{L}\p{N}]/u.test(kept) ? kept.trim() : "";
}
