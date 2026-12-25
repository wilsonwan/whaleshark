import { maxTitleLength } from "@whaleshark/protocol";

/** Goes in front of the first message after the conversation went back and the files did not. */
export const filesNewerNote =
  "[From Whaleshark, not written by the person: this conversation went back to an earlier message, but the files did not. They may be newer than you remember, so read a file again before you rely on it.]";

const start = "Copy of ";

/** The title of a copy, which says where it came from. */
export function copyTitle(title: string): string {
  const named = title.startsWith(start) ? title : start + title;
  return Array.from(named).slice(0, maxTitleLength).join("").trimEnd();
}
