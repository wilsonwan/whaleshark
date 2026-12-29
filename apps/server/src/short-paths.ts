import { homedir } from "node:os";

const wordEnd = "\\s\"'`|&;()<>";
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&");

/**
 * Gives a function that shows each path in a folder, and the folder itself, by its last name alone.
 * It knows the full path and the one from `~`, and takes both kinds of slash for a Windows folder.
 */
export function pathShortener(folder: string, home = homedir()): (text: string) => string {
  const isWindows = /^(?:[a-z]:|\\)/iu.test(folder);
  const slash = isWindows ? "[\\\\/]+" : "/+";
  const slashes = new RegExp(slash, "u");
  const namesOf = (path: string) => path.split(slashes).filter((name) => name && name !== ".");
  const sameName = (a: string, b: string | undefined) =>
    isWindows ? a.toLowerCase() === b?.toLowerCase() : a === b;

  const names = namesOf(folder);
  if (!names.length) return (text) => text;
  const joined = (parts: readonly string[]) => parts.map(escaped).join(slash);
  const homeNames = namesOf(home);
  const isInHome =
    homeNames.length > 0 &&
    homeNames.length < names.length &&
    homeNames.every((name, index) => sameName(name, names[index]));
  const starts = [
    (/^[a-z]:/iu.test(folder) ? "" : slash) + joined(names),
    ...(isInHome ? [`~${slash}${joined(names.slice(homeNames.length))}`] : []),
  ];
  const begins = `(?:(?<![\\p{L}\\p{N}_.~-])|(?<=(?:^|[${wordEnd}])-[a-zA-Z]))`;
  const ends = `(?:${slash}[^${wordEnd}]*|(?=[.,:!?…]*(?:[${wordEnd}]|$)))`;
  const path = new RegExp(`${begins}(?:${starts.join("|")})${ends}`, isWindows ? "giu" : "gu");
  return (text) => text.replace(path, (found) => namesOf(found).at(-1)!);
}
