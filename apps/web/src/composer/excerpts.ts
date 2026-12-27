import { maxQuoteLinks, type QuoteLink } from "@whaleshark/protocol";

const quoted = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => "> " + line)
    .join("\n");

const kinds = {
  quote: { write: ({ text }: Excerpt) => quoted(text) },
  cited: {
    write: ({ source, text }: Excerpt) =>
      `From ${source.replace(/[\r\n]+/g, " ")}:\n\n${quoted(text)}`,
  },
  /** Comments on lines, which name their places themselves. */
  comments: { write: ({ text }: Excerpt) => text },
  /** Lines of a terminal, in a fence that nothing in them can close. */
  terminal: {
    write: ({ source, text }: Excerpt) => fencedText(source, text),
  },
};

export type ExcerptKind = keyof typeof kinds;

/** Words from elsewhere in the app that wait in a message box and go out with the message. */
export interface Excerpt {
  /** How the words are written in the message. */
  kind: ExcerptKind;
  /** Where the words are from, as a person would say it. */
  source: string;
  place?: Pick<QuoteLink, "item" | "seq">;
  text: string;
}

export const isExcerptKind = (kind: unknown): kind is ExcerptKind =>
  typeof kind === "string" && Object.hasOwn(kinds, kind);

export const sameExcerpt = (one: Excerpt, other: Excerpt) =>
  one.kind === other.kind && one.source === other.source && one.text === other.text;

/** Both lists, with each excerpt once. */
export const joinExcerpts = (first: readonly Excerpt[], second: readonly Excerpt[]) => [
  ...first,
  ...second.filter((excerpt) => !first.some((other) => sameExcerpt(other, excerpt))),
];

export function fencedText(source: string, text: string) {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `From ${source}:\n\n${fence}\n${text}\n${fence}`;
}

export const pictureSource = (id: string) => "Browser picture " + id;

export function withNotes(
  excerpts: readonly Excerpt[],
  files: readonly { id: string; name: string; note?: string }[],
): readonly Excerpt[] {
  return [
    ...excerpts,
    ...files.flatMap(({ note, name, id }): Excerpt[] =>
      note ? [{ kind: "comments", source: pictureSource(id), text: `${name} · ${note}` }] : [],
    ),
  ];
}

export function pickedCommand(text: string, command: unknown) {
  return typeof command === "string" &&
    command.startsWith("/") &&
    /^\S+/u.exec(text)?.[0] === command
    ? command
    : undefined;
}

export function withExcerpts(excerpts: readonly Excerpt[], text: string, command?: string) {
  if (!excerpts.length) return text;
  const rest = command ? text.slice(command.length).replace(/^ /, "") : text;
  return [command, ...excerpts.map((excerpt) => kinds[excerpt.kind].write(excerpt)), rest]
    .filter(Boolean)
    .join("\n\n");
}

export function quoteLinks(excerpts: readonly Excerpt[], command?: string) {
  const links: QuoteLink[] = [];
  let start = command ? command.length + 2 : 0;
  for (const excerpt of excerpts) {
    const words = kinds[excerpt.kind].write(excerpt);
    if (!words) continue;
    const end = start + words.length;
    if (excerpt.kind === "quote" && excerpt.place) links.push({ ...excerpt.place, start, end });
    if (links.length === maxQuoteLinks) break;
    start = end + 2;
  }
  return links;
}
