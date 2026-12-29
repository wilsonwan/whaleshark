import {
  maxCommandDescriptionLength,
  type AgentCommand,
  type SavedPrompt,
} from "@whaleshark/protocol";

/** One row of the list that `/` or `@` opens. */
export type Offer =
  | { kind: "skill"; name: string; about: string }
  | { kind: "command"; name: string; about: string }
  | { kind: "prompt"; id: string; name: string; about: string; text: string }
  | {
      kind: "thread";
      id: string;
      /** What stands after "@" for it. */
      name: string;
      title: string;
      about: string;
      /** Its last activity, when its title does not tell it from another one. */
      active: number | null;
    }
  | { kind: "file"; path: string };

/** The word at the caret that opens a list. `end` is where the word ends. */
export type Word = { sign: "/" | "@"; start: number; end: number; query: string };

export function wordAt(text: string, caret: number): Word | null {
  const opened = /(?:^|\s)([/@])(\S*)$/u.exec(text.slice(0, caret));
  if (!opened) return null;
  const sign = opened[1] as Word["sign"];
  const start = caret - opened[2]!.length - 1;
  const end = sign === "/" ? caret + /^\S*/u.exec(text.slice(caret))![0].length : caret;
  return { sign, start, end, query: text.slice(start + 1, end) };
}

/** The most rows of one kind. */
export const maxOffers = 50;

function matching<T extends { name: string }>(entries: readonly T[], query: string): T[] {
  const needle = query.toLowerCase();
  const first: T[] = [];
  const other: T[] = [];
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (name.startsWith(needle)) first.push(entry);
    else if (name.includes(needle)) other.push(entry);
  }
  return first.concat(other).slice(0, maxOffers);
}

const oneLine = (text: string) =>
  text.trim().replace(/\s+/gu, " ").slice(0, maxCommandDescriptionLength);

/** Skills first, then saved prompts, then the agent's own commands. */
export function offersOf(
  skills: readonly AgentCommand[],
  prompts: readonly SavedPrompt[],
  commands: readonly AgentCommand[],
  query: string,
): Offer[] {
  const known = new Set(skills.map(({ name }) => name));
  const reported = commands.filter(({ name }) => !known.has(name));
  const row =
    (kind: "skill" | "command") =>
    ({ name, description, hint }: AgentCommand): Offer => ({
      kind,
      name,
      about: oneLine(description || hint || ""),
    });
  return [
    ...matching([...skills, ...reported.filter(({ skill }) => skill)], query).map(row("skill")),
    ...matching(prompts, query).map(({ id, name, text }): Offer => ({
      kind: "prompt",
      id,
      name,
      about: oneLine(text),
      text,
    })),
    ...matching(
      reported.filter(({ skill }) => !skill),
      query,
    ).map(row("command")),
  ];
}

/** A path as the message names it. */
export const mention = (path: string) => `@${/\s/u.test(path) ? `"${path}"` : path} `;

/** The message with the picked row in place of the word, and where the caret goes. */
export function put(value: string, word: Word, offer: Offer): { text: string; caret: number } {
  const before = value.slice(0, word.start);
  const after = value.slice(word.end);
  if (offer.kind === "command") {
    // Agents run a command of their own only at the start of a message.
    const start = `/${offer.name} `;
    const rest = before + (before ? after.replace(/^[ \t]/u, "") : after);
    return { text: start + rest, caret: before ? start.length + rest.length : start.length };
  }
  const written =
    offer.kind === "prompt"
      ? offer.text
      : offer.kind === "file"
        ? mention(offer.path)
        : offer.kind === "thread"
          ? `@${offer.name} `
          : `/${offer.name} `;
  return { text: before + written + after, caret: before.length + written.length };
}
