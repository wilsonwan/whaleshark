export interface SkillFile {
  name?: string;
  description?: string;
  /** False for a skill that only the agent starts. */
  forPeople: boolean;
}

const fence = /^---[ \t]*$/;
const field = /^([\w-]+):(?:[ \t]+(.*))?$/;
const block = /^[|>][-+\d]*(?:[ \t]+#.*)?$/;

const quotedWithComment = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]+#/;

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
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const fields = new Map<string, string>();
  if (fence.test(lines[0]!)) {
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
    for (const line of lines.slice(1)) {
      if (fence.test(line)) break;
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
