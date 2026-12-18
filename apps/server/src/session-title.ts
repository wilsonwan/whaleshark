import { maxTitleLength } from "@whaleshark/protocol";

export function shortTextPrompt(message: string) {
  return JSON.stringify({ message });
}

export function prefix(text: string, limit: number): string {
  let end = 0;
  for (const point of text) {
    end += point.length;
    if (--limit === 0) break;
  }
  return text.slice(0, end);
}

function plainTitle(text: string): string {
  const clean = text
    .replace(/\p{Cs}/gu, "�")
    .replace(/\p{Cc}/gu, (point) => (point.charCodeAt(0) <= 127 ? " " : point))
    .replace(/\s+/gu, " ")
    .trim();
  const points = Array.from(clean);
  if (points.length <= maxTitleLength) return clean;
  let end = maxTitleLength - 1;
  if (points[end] !== " ") {
    const space = points.lastIndexOf(" ", end - 1);
    if (space >= end - 40) end = space;
  }
  return points.slice(0, end).join("") + "…";
}

export function firstTitle(text: string): string {
  return plainTitle(prefix(text, 1000));
}

const scripts = [
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  /\p{Script=Hangul}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Arabic}/u,
  /\p{Script=Hebrew}/u,
  /\p{Script=Thai}/u,
  /\p{Script=Devanagari}/u,
];

/** False for a title in a script that the message has no letter of. Latin and Greek letters always pass. */
export function sharesScripts(title: string, message: string): boolean {
  return scripts.every((script) => !script.test(title) || script.test(message));
}

const closingMark: Record<string, string> = {
  '"': '"',
  "'": "'",
  "“": "”",
  "‘": "’",
  "`": "`",
  "*": "*",
};

export function agentTitle(answer: string): string {
  const lines = prefix(answer, 10_000).split(/[\r\n\u2028\u2029]/u);
  let line = lines.find((part) => part.trim())?.trim() ?? "";
  let stop = false;
  for (;;) {
    if (/^title:/i.test(line)) line = line.slice(6).trimStart();
    if (!stop && line.endsWith(".")) {
      line = line.slice(0, -1).trimEnd();
      stop = true;
    }
    if (line.length < 2 || closingMark[line[0]] !== line.at(-1)) break;
    line = line.slice(1, -1).trim();
  }
  return plainTitle(line);
}
