import { cleanOutput } from "./tool-output.ts";

function literalPattern(query: string) {
  const literal = query.replace(/[.*+?^$\x7b\x7d()|[\]\\]/gu, "\\$&");
  return new RegExp(literal, "giu");
}

export function countOccurrences(text: string, query: string) {
  if (!query.trim()) return 0;
  const pattern = literalPattern(query);
  let count = 0;
  while (pattern.test(text)) count++;
  return count;
}

/** UTF-16 offsets of non-overlapping matches in reading order. */
export function* occurrences(text: string, query: string) {
  if (!query.trim()) return;
  for (const match of text.matchAll(literalPattern(query))) yield match.index;
}

function inline(line: string, depth = 0): string {
  return line.replace(
    /(\x60+)(.+?)\1|!?\[([^\]\n]*)\]\([^)\n]*\)|\\([\\\x60*_[\]{}()#+.!-])|(\*\*|~~|\*)(\S(?:.*?\S)?)\5|(?<![\p{L}\p{N}_])(__?)(\S(?:.*?\S)?)\7(?![\p{L}\p{N}_])/gu,
    (
      _,
      _ticks: string,
      code: string | undefined,
      label: string | undefined,
      escaped: string | undefined,
      _mark: string,
      words: string | undefined,
      _underscores: string,
      emphasis: string,
    ) => {
      const inner = label ?? words ?? emphasis;
      return code ?? escaped ?? (depth >= 4 ? inner : inline(inner, depth + 1));
    },
  );
}

function displayed(text: string) {
  let fence = "";
  let quoted = false;
  let itemIndent = "";
  const lines: string[] = [];
  const paragraph: string[] = [];
  function flush() {
    if (!paragraph.length) return;
    lines.push(inline(paragraph.join(" ")));
    paragraph.length = 0;
  }
  for (const raw of text.split(/\r\n?|\n/u)) {
    let line: string = fence && !quoted ? raw : raw.replace(/^ {0,3}>[ \t]?/u, "");
    const inQuote: boolean = line !== raw;
    if (inQuote !== quoted) {
      flush();
      quoted = inQuote;
      itemIndent = "";
      fence = "";
    }
    if (fence) {
      if (line.trimStart().startsWith(fence)) fence = "";
      lines.push(fence ? line : "");
      continue;
    }
    const marker = /^ {0,3}(?:[-*+]|\d+[.)])\s+/u.exec(line);
    if (marker) {
      flush();
      itemIndent = " ".repeat(marker[0].length);
      line = line.slice(marker[0].length);
    } else if (itemIndent && line.startsWith(itemIndent)) line = line.slice(itemIndent.length);
    else if (!line.trim()) itemIndent = "";
    const start = /^ {0,3}(\x60{3,}|~{3,})/u.exec(line);
    const body = line.replace(/^ {0,3}#{1,6}\s+/u, "");
    if (
      start ||
      body !== line ||
      !line.trim() ||
      /^(?: {4}|\t| {0,3}(?:\||[-=_*]{3,}$))/u.test(line)
    ) {
      flush();
      fence = start?.[1] ?? "";
      lines.push(fence ? "" : inline(body));
    } else {
      const hard = line.endsWith("  ") || line.endsWith("\\");
      paragraph.push(hard ? line.trimStart() : line.trim());
      if (hard) flush();
    }
  }
  flush();
  return lines.join("\n");
}

type Change = {
  path: string;
  oldPath?: string;
  hunks?: readonly { lines: readonly { text: string }[] }[];
};
type Fields = {
  kind: string;
  text?: string;
  automatic?: unknown;
  news?: unknown;
  details?: { kind: string; questions?: readonly { text: string; header: string | null }[] };
  answers?: readonly { chosen: readonly string[]; written: string | null }[];
  tool?: {
    kind: string;
    command?: string;
    path?: string | null;
    query?: string;
    url?: string;
    name?: string;
    summary?: string | null;
    input?: string | null;
    output?: string | null;
    changes?: readonly Change[];
  };
};

/** The readable parts in display order. Visuals are searched separately, as one card. */
export function timelineWords(item: Fields): string[] {
  switch (item.kind) {
    case "user":
      return item.automatic || item.news ? [] : [item.text!];
    case "notice":
      return [item.text!];
    case "agent":
    case "thinking":
      return [displayed(item.text!)];
    case "request": {
      if (item.details?.kind !== "question") return [];
      return item.details.questions!.flatMap((q, i) => {
        const answer = item.answers?.[i];
        return [q.header, displayed(q.text), ...(answer?.chosen ?? []), answer?.written].filter(
          (s): s is string => !!s,
        );
      });
    }
    case "tool": {
      const t = item.tool!;
      if (t.changes)
        return t.changes.flatMap((c) =>
          [
            c.oldPath,
            c.path,
            ...(c.hunks?.map((h) => h.lines.map((line) => line.text).join("\n")) ?? []),
          ].filter((s): s is string => !!s),
        );
      const output = t.output && cleanOutput(t.output);
      const summary =
        t.summary && ![t.input, output, t.name].some((value) => value?.includes(t.summary!))
          ? t.summary
          : null;
      return [t.command, t.query, t.path, t.url, t.name, summary, t.input, output].filter(
        (s): s is string => !!s,
      );
    }
    default:
      return [];
  }
}
