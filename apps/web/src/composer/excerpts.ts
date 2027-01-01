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
  /** What the person says about the words, for the kinds that `canHaveComment`. */
  comment?: string;
}

export const isExcerptKind = (kind: unknown): kind is ExcerptKind =>
  typeof kind === "string" && Object.hasOwn(kinds, kind);

export const canHaveComment = ({ kind }: Excerpt) => kind === "quote" || kind === "cited";

export const commentOf = (excerpt: Excerpt) =>
  (canHaveComment(excerpt) && excerpt.comment) || undefined;

export const hasComment = (excerpts: readonly Excerpt[]) =>
  excerpts.some(
    (excerpt) =>
      commentOf(excerpt) !== undefined ||
      (excerpt.kind === "comments" && excerpt.text.trim() !== ""),
  );

/** The words with that comment in place of the one they had. */
export function withComment({ comment: _, ...words }: Excerpt, comment: string): Excerpt {
  const said = comment.replace(/\r\n?/g, "\n").trim();
  return said && canHaveComment(words) ? { ...words, comment: said } : words;
}

export const sameWords = (one: Excerpt, other: Excerpt) =>
  one.kind === other.kind && one.source === other.source && one.text === other.text;

export const sameExcerpt = (one: Excerpt, other: Excerpt) =>
  sameWords(one, other) && commentOf(one) === commentOf(other);

/** Both lists, with each excerpt once. The same words stay twice where their comments differ. */
export function joinExcerpts(first: readonly Excerpt[], second: readonly Excerpt[]) {
  const joined: Excerpt[] = [];
  for (const excerpt of [...first, ...second]) {
    const same = joined.filter((other) => sameWords(other, excerpt));
    const comment = commentOf(excerpt);
    if (same.some((other) => comment === undefined || commentOf(other) === comment)) continue;
    const bare = same.find((other) => commentOf(other) === undefined);
    if (bare) joined[joined.indexOf(bare)] = { ...excerpt, ...bare, comment };
    else joined.push(excerpt);
  }
  return joined;
}

/** What names a message with nothing in its box: the first comment and its words, or the words. */
export function nameOfExcerpts(excerpts: readonly Excerpt[] = []) {
  const [first] = excerpts;
  const commented = excerpts.find((excerpt) => commentOf(excerpt) !== undefined);
  const named = commented ?? first;
  return named && [commentOf(named), named.text.trim()].filter(Boolean).join(" · ");
}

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
  const written = excerpts.flatMap((excerpt) => [
    kinds[excerpt.kind].write(excerpt),
    commentOf(excerpt),
  ]);
  return [command, ...written, rest].filter(Boolean).join("\n\n");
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
    const comment = commentOf(excerpt);
    start = end + 2 + (comment ? comment.length + 2 : 0);
  }
  return links;
}
