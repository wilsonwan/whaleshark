const kinds = {
  quote: {
    write: ({ text }: Excerpt) =>
      text
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) => "> " + line)
        .join("\n"),
  },
  /** Comments on lines, which name their places themselves. */
  comments: { write: ({ text }: Excerpt) => text },
};

export type ExcerptKind = keyof typeof kinds;

/** Words from elsewhere in the app that wait in a message box and go out with the message. */
export interface Excerpt {
  /** How the words are written in the message. */
  kind: ExcerptKind;
  /** Where the words are from, as a person would say it. */
  source: string;
  text: string;
}

export const isExcerptKind = (kind: unknown): kind is ExcerptKind =>
  typeof kind === "string" && Object.hasOwn(kinds, kind);

const same = (one: Excerpt, other: Excerpt) =>
  one.kind === other.kind && one.source === other.source && one.text === other.text;

/** Both lists, with each excerpt once. */
export const joinExcerpts = (first: readonly Excerpt[], second: readonly Excerpt[]) => [
  ...first,
  ...second.filter((excerpt) => !first.some((other) => same(other, excerpt))),
];

/** The message as the agent gets it: the excerpts, then what the person wrote. */
export const withExcerpts = (excerpts: readonly Excerpt[], text: string) =>
  [...excerpts.map((excerpt) => kinds[excerpt.kind].write(excerpt)), text]
    .filter(Boolean)
    .join("\n\n");
