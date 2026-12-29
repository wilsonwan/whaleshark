export interface SkillFile {
  name?: string;
  description?: string;
  /** False for a skill that only the agent starts. */
  forPeople: boolean;
}

const fence = /^---[ \t]*(?:\r?\n|$)/mu;
const field = /^([\w-]+):(?:[ \t]+(.*))?$/;
const block = /^[|>][-+\d]*(?:[ \t]+#.*)?$/;

const quotedWithComment = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]+#/;

function parts(source: string) {
  const text = source.replace(/^\uFEFF/, "");
  const opening = fence.exec(text);
  if (opening?.index !== 0) return { header: "", body: text };
  const rest = text.slice(opening[0].length);
  const closing = fence.exec(rest);
  if (!closing) return { header: rest, body: "" };
  return {
    header: rest.slice(0, closing.index),
    body: rest.slice(closing.index + closing[0].length),
  };
}

export function skillBody(text: string): string {
  return parts(text).body;
}

function unquoted(value: string): string {
  const text = quotedWithComment.exec(value)?.[1] ?? value;
  if (/^".*"$/s.test(text)) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text.slice(1, -1);
    }
  }
  if (/^'.*'$/s.test(text)) return text.slice(1, -1).replaceAll("''", "'");
  return text.replace(/[ \t]#.*$/, "").trim();
}

/** Reads the fields that name a skill, from the part of the YAML that skills use for them. */
export function readSkillFile(text: string): SkillFile {
  const { header } = parts(text);
  const fields = new Map<string, string>();
  if (header) {
    let name: string | undefined;
    let value: string[] = [];
    const keep = () => {
      if (name === undefined || fields.has(name)) return;
      const [first = "", ...rest] = value;
      const more = rest.map((line) => line.trim()).filter(Boolean);
      fields.set(
        name,
        block.test(first) ? more.join(" ") : unquoted([first, ...more].join(" ").trim()),
      );
    };
    for (const line of header.split(/\r?\n/)) {
      const found = field.exec(line);
      if (!found) {
        value.push(line);
        continue;
      }
      keep();
      name = found[1]!;
      value = [found[2]?.trim() ?? ""];
    }
    keep();
  }
  return {
    ...(fields.get("name") && { name: fields.get("name")! }),
    ...(fields.get("description") && { description: fields.get("description")! }),
    forPeople: fields.get("user-invocable") !== "false",
  };
}
