import { maxGitWrittenBodyLength, maxTitleLength, type Result } from "@whaleshark/protocol";
import { prefix, titleLine } from "./session-title.ts";

function normalise(text: string) {
  return text
    .replace(/[\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\p{Cs}/gu, "�")
    .replace(/\r\n?|[\u0085\u2028\u2029]/gu, "\n");
}

const mention =
  /(?<![\p{L}\p{Nd}`_.-])@[\p{L}\p{Nd}][\p{L}\p{Nd}-]*(?:\/[\p{L}\p{Nd}][\p{L}\p{Nd}-]*)?/gu;

function protect(text: string, limit: number): string {
  let result = "";
  const spans: [number, number][] = [];
  function span(code: string) {
    const start = result.length;
    result += code;
    spans.push([start, result.length]);
  }
  function prose(value: string) {
    let from = 0;
    for (const match of value.matchAll(mention)) {
      if (match.index === 0 && result.endsWith("`")) continue;
      result += value.slice(from, match.index);
      if (result.endsWith("\\")) result += " ";
      span("`" + match[0] + "`");
      from = match.index + match[0].length;
      if (value[from] === "`") result += " ";
    }
    result += value.slice(from);
  }

  function inline(line: string) {
    const runs = [...line.matchAll(/`+/g)];
    const closing = new Map<string, number>();
    const next = new Map<number, number>();
    for (let i = runs.length - 1; i >= 0; i--) {
      const marks = runs[i][0];
      const end = closing.get(marks);
      if (end !== undefined) next.set(i, end);
      closing.set(marks, i);
    }
    let from = 0;
    for (let i = 0; i < runs.length; i++) {
      const open = runs[i];
      if (line[open.index - 1] === "\\") continue;
      const end = next.get(i);
      if (end === undefined) {
        if (open[0].length === 1 && line.slice(open.index + 1).includes("@")) {
          prose(line.slice(from, open.index));
          result += "\\`";
          from = open.index + 1;
        }
        continue;
      }
      prose(line.slice(from, open.index));
      if (result.endsWith("`")) result += " ";
      from = runs[end].index + open[0].length;
      span(line.slice(open.index, from));
      i = end;
    }
    prose(line.slice(from));
  }

  const paragraph: string[] = [];
  function flush() {
    if (!paragraph.length) return;
    inline(paragraph.join("\n"));
    paragraph.length = 0;
  }
  let fence = "";
  let fenceIndent = 0;
  let indented = false;
  let listIndent = 0;
  let table = false;
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    const indent = /^[ \t]*/u.exec(line)![0].replaceAll("\t", "    ").length;
    if (fence && line && indent < fenceIndent) fence = "";
    const item = /^\s*(?:[-+*]|\d{1,9}[.)])(?:\s+|$)/u.exec(line);
    if (!fence && line && indent < listIndent) listIndent = 0;
    const code: boolean = indented && indent >= listIndent + 4;
    if (!fence && item && !code) listIndent = item[0].replaceAll("\t", "    ").length;
    const content = item && !fence ? line.slice(item[0].length) : line.trimStart();
    const marks: RegExpExecArray | null =
      indent < listIndent + 4 && !code ? /^(`{3,}|~{3,})(.*)$/u.exec(content) : null;
    if (fence) {
      if (marks?.[1].startsWith(fence) && !marks[2].trim()) fence = "";
    } else if (marks && !(marks[1][0] === "`" && marks[2].includes("`"))) {
      fence = marks[1];
      fenceIndent = listIndent;
    } else if (line && !code) {
      const block = /^(?:>|#{1,6}(?:\s|$)|=+$|(?:-\s*){3,}$|(?:\*\s*){3,}$|(?:_\s*){3,}$|<)/u.test(
        line.trimStart(),
      );
      if (block || item) {
        flush();
        table = false;
      }
      if (
        line.includes("|") &&
        /^\|?\s*:?-+:?(?:\s*\|\s*:?-+:?)*\s*\|?$/u.test(lines[index + 1]?.trim() ?? "")
      ) {
        flush();
        table = true;
      }
      if (!paragraph.length && result) result += "\n";
      if (table) {
        for (const [column, cell] of line.split(/(?<!\\)\|/u).entries()) {
          if (column) result += "|";
          inline(cell);
        }
      } else {
        paragraph.push(line);
        if (block) flush();
      }
      indented = false;
      continue;
    }
    flush();
    if (result) result += "\n";
    result += line;
    table = false;
    indented = !fence && (!line || code);
  }
  flush();
  if (prefix(result, limit) === result) return result;
  const suffix = limit === maxTitleLength ? "…" : "\n…";
  let end = prefix(result, limit - suffix.length).length;
  const line = result.lastIndexOf("\n", end);
  if (line >= 0) end = line;
  for (const [start, stop] of spans) {
    if (start < end && stop > end) {
      end = start;
      break;
    }
  }
  return (result.slice(0, end).trimEnd() + suffix).trim();
}

type Scrub = (text: string) => string;
const unchanged: Scrub = (text) => text;

function subjectLine(text: string, scrub: Scrub, keepStop = false) {
  const line = normalise(scrub(text)).replace(/(?!\n)\p{Cc}/gu, " ");
  return scrub(titleLine(line, { keepStop }));
}

function title(text: string, scrub: Scrub, keepStop = false) {
  return protect(subjectLine(text, scrub, keepStop), maxTitleLength);
}

/** The first line of an answer as a commit's text, which a forge shows without Markdown. */
export function textLine(text: string, scrub: Scrub = unchanged, keepStop = false) {
  return subjectLine(text, scrub, keepStop).trim();
}

function body(text: string, scrub: Scrub, limit = 8000) {
  const clean = normalise(scrub(text))
    .replace(/(?![\n\t])\p{Cc}/gu, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
  return protect(scrub(clean), limit);
}

/** What a fence around the whole answer holds, the answer without one, or undefined for a fence without an end. */
function unfenced(answer: string) {
  const text = answer.replace(/\r\n?/g, "\n").trim();
  const fence = /^(`{3,}|~{3,})[^\n]*\n/u.exec(text);
  if (!fence) return text;
  const closing = "\n" + fence[1];
  return text.endsWith(closing) ? text.slice(fence[0].length, -closing.length).trim() : undefined;
}

/** A commit's text that follows a person's own rules, which may ask for more than one line. */
export function readRuledCommit(
  answer: string,
  scrub: Scrub = unchanged,
): Pick<Result<"git.writeMessage">, "message" | "body"> {
  const text = normalise(scrub(unfenced(prefix(answer, 20_000)) ?? "")).trimStart();
  const end = text.indexOf("\n");
  if (end < 0) return { message: textLine(text, scrub, true) };
  const below = body(text.slice(end), scrub, maxGitWrittenBodyLength);
  return { message: textLine(text.slice(0, end), scrub, true), ...(below && { body: below }) };
}

export function readProposal(answer: string, scrub: Scrub = unchanged, keepStop = false) {
  const bounded = prefix(answer, 20_000);
  const text = unfenced(bounded);
  if (text === undefined) return;
  let subject: string;
  let description: string;
  if (text.startsWith("{")) {
    if (bounded.length !== answer.length) return;
    try {
      const value: unknown = JSON.parse(text);
      if (
        !value ||
        typeof value !== "object" ||
        !("title" in value) ||
        typeof value.title !== "string" ||
        !("description" in value) ||
        typeof value.description !== "string"
      )
        return;
      subject = value.title;
      description = value.description;
    } catch {
      return;
    }
  } else {
    const end = text.search(/[\n\u0085\u2028\u2029]/u);
    subject = end < 0 ? text : text.slice(0, end);
    description = end < 0 ? "" : text.slice(end + 1);
  }
  const clean = title(subject, scrub, keepStop);
  if (clean) return { title: clean, body: body(description, scrub) };
}

export function plainProposal(
  subjects: readonly string[],
  sessionTitle: string,
  branch: string,
  scrub: Scrub = unchanged,
) {
  return {
    title:
      title(subjects[0] ?? "", scrub) ||
      title(sessionTitle, scrub) ||
      title(branch, scrub) ||
      title("Update branch", scrub),
    body: body(
      subjects
        .slice(0, 50)
        .map((line) => subjectLine(line, scrub))
        .filter(Boolean)
        .map((line) => "- " + line)
        .join("\n"),
      scrub,
    ),
  };
}
