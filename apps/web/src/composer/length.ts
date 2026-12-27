import { maxMessageLength } from "@whaleshark/protocol";
import { withExcerpts, type Excerpt } from "./excerpts";

function fits(text: string) {
  if (text.length <= maxMessageLength) return true;
  let count = 0;
  for (const _ of text) if (++count > maxMessageLength) return false;
  return true;
}

/** Why a message cannot go, when it is longer than the server takes. */
export function tooLong(
  text: string,
  excerpts: readonly Excerpt[] = [],
  command?: string,
): string | null {
  const full = withExcerpts(excerpts, text, command);
  if (fits(full)) return null;
  return excerpts.length > 0 && fits(text)
    ? "This is too long with the words you added. Remove some of them."
    : `This message is too long. Shorten it to ${maxMessageLength.toLocaleString("en-GB")} characters.`;
}
