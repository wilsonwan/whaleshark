/** The words before the id of a thread in the address of a link to it. */
export const threadScheme = "thread:";

/** A link to a thread in Markdown, which stays whole whatever its title has in it. */
export const threadLink = ({ id, title }: { id: string; title: string }) =>
  `[${title.replace(/[[\]\\]/gu, "\\$&")}](${threadScheme}${id})`;
