import { maxMessageLength } from "@whaleshark/protocol";
import { withExcerpts, type Excerpt } from "./excerpts";

/** Why a message cannot go, when it is longer than the server takes. */
export function tooLong(text: string, excerpts: readonly Excerpt[] = []): string | null {
  const full = withExcerpts(excerpts, text);
  if (full.length <= maxMessageLength || Array.from(full).length <= maxMessageLength) return null;
  return excerpts.length > 0 && Array.from(text).length <= maxMessageLength
    ? "This is too long with the words you added. Remove some of them."
    : `This message is too long. Shorten it to ${maxMessageLength.toLocaleString("en-GB")} characters.`;
}
