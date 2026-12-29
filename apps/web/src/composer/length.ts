import { maxMessageLength } from "@whaleshark/protocol";
import { withExcerpts, type Excerpt } from "./excerpts";

function fits(text: string, most: number) {
  if (text.length <= most) return true;
  let count = 0;
  for (const _ of text) if (++count > most) return false;
  return true;
}

/** Why a message cannot go, when it is longer than `most`, what the server takes. */
export function tooLong(
  text: string,
  excerpts: readonly Excerpt[] = [],
  command?: string,
  most = maxMessageLength,
): string | null {
  const full = withExcerpts(excerpts, text, command);
  if (fits(full, most)) return null;
  return excerpts.length > 0 && fits(text, most)
    ? "This is too long with the words you added. Remove some of them."
    : `This message is too long. Shorten it to ${most.toLocaleString("en-GB")} characters.`;
}
