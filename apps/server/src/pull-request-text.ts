import { maxTitleLength } from "@whaleshark/protocol";
import { agentTitle, prefix } from "./session-title.ts";

function normalise(text: string) {
  return text.replace(/\p{Cs}/gu, "�").replace(/\r\n?|[\u0085\u2028\u2029]/gu, "\n");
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

  let fence = "";
  const paragraph: string[] = [];
  function flush() {
    if (!paragraph.length) return;
    inline(paragraph.join("\n"));
    paragraph.length = 0;
  }
  let indented = false;
  for (const line of text.split("\n")) {
    const marks = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (marks?.[1].startsWith(fence) && !marks[2].trim()) fence = "";
    } else if (marks && !(marks[1][0] === "`" && marks[2].includes("`"))) {
      fence = marks[1];
    } else if (line && !(indented && /^(?:    |\t)/.test(line))) {
      if (!paragraph.length && result) result += "\n";
      paragraph.push(line);
      indented = false;
      continue;
    }
    flush();
    if (result) result += "\n";
    result += line;
    indented = !fence && (!line || /^(?:    |\t)/.test(line));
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

function subjectLine(text: string) {
  return agentTitle(normalise(text).replace(/(?!\n)\p{Cc}/gu, " "));
}

function title(text: string) {
  return protect(subjectLine(text), maxTitleLength);
}

function body(text: string) {
  const clean = normalise(text)
    .replace(/(?![\n\t])\p{Cc}/gu, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
  return protect(clean, 8000);
}

export function readProposal(answer: string) {
  const bounded = prefix(answer, 20_000);
  let text = bounded.replace(/\r\n?/g, "\n").trim();
  const fence = /^(`{3,}|~{3,})[^\n]*\n/u.exec(text);
  if (fence) {
    const closing = "\n" + fence[1];
    if (!text.endsWith(closing)) return;
    text = text.slice(fence[0].length, -closing.length).trim();
  }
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
  const clean = title(subject);
  if (clean) return { title: clean, body: body(description) };
}

export function plainProposal(subjects: readonly string[], sessionTitle: string, branch: string) {
  return {
    title: title(subjects[0] ?? "") || title(sessionTitle) || title(branch) || "Update branch",
    body: body(
      subjects
        .slice(0, 50)
        .map(subjectLine)
        .filter(Boolean)
        .map((line) => "- " + line)
        .join("\n"),
    ),
  };
}
