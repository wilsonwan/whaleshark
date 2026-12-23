export interface NamedInput {
  name: string;
  value: string;
  /** Whether it is what the tool works on, such as a command, a path or an address. */
  main: boolean;
}

const mainNames = [
  "command",
  "cmd",
  "script",
  "path",
  "file path",
  "notebook path",
  "url",
  "uri",
  "resources",
  "query",
  "pattern",
];

const mostInputs = 100;
const deepest = 8;

const plainName = (key: string) =>
  key
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/_+/g, " ")
    .trim()
    .toLowerCase();

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const isList = (value: unknown): value is object => typeof value === "object" && value !== null;

function flatten(names: readonly string[], value: unknown, found: NamedInput[]) {
  if (isList(value) && names.length < deepest) {
    const entries = Object.entries(value);
    const texts = entries.map(([, each]) => (typeof each === "string" ? each : null));
    const plain = Array.isArray(value) && !texts.includes(null);
    if (entries.length > 0 && !plain) {
      for (const [key, each] of entries) {
        const name = Array.isArray(value) ? String(Number(key) + 1) : plainName(key) || `“${key}”`;
        flatten([...names, name], each, found);
      }
      return;
    }
    if (entries.length > 0) {
      add(names, texts.join("\n"), found);
      return;
    }
  }
  add(names, typeof value === "string" ? value : JSON.stringify(value), found);
}

function add(names: readonly string[], value: string, found: NamedInput[]) {
  const main = names.length === 1 && mainNames.includes(names[0]!);
  found.push({
    name: capitalised(names.join(" › ")),
    value: value === "" ? "(empty)" : value,
    main,
  });
}

/**
  Every input of a tool, those it works on first. Null for an input that is not an object with
  names, or one with too many to read, which is then shown as it came.
*/
export function namedInputs(input: string): NamedInput[] | null {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return null;
  }
  if (!isList(value) || Array.isArray(value)) return null;
  const found: NamedInput[] = [];
  for (const [key, each] of Object.entries(value))
    flatten([plainName(key) || `“${key}”`], each, found);
  if (found.length > mostInputs) return null;
  return [...found.filter((each) => each.main), ...found.filter((each) => !each.main)];
}
