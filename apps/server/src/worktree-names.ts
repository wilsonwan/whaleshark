import { basename } from "node:path";
import { maxBranchHintCharacters } from "@whaleshark/protocol";

export const maxFolderNameBytes = 64;
export const maxSlugBytes = 40;
export const maxSlugWords = 6;
export const maxNameSuffix = 99;

function folderName(text: string, empty: string): string {
  const name = text
    .replace(/[^A-Za-z0-9._-]/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, maxFolderNameBytes);
  return name === "" ? empty : name;
}

export function repositoryFolderName(root: string): string {
  return folderName(basename(root), "repository");
}

export function branchFolderName(branch: string): string {
  return folderName(branch.replaceAll("/", "-"), "worktree");
}

export function branchSlug(hint: string): string {
  const words = Array.from(hint)
    .slice(0, maxBranchHintCharacters)
    .join("")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, maxSlugWords)
    .join("-");
  if (words.length <= maxSlugBytes) return words === "" ? "session" : words;
  const cut = words.lastIndexOf("-", maxSlugBytes);
  return words.slice(0, cut > 0 ? cut : maxSlugBytes);
}

/**
 * The names tried in turn: the name itself, then `-2` to `-99` after it. With `maxBytes`, whole
 * characters are cut from the end of the name where a number would make it longer than that.
 */
export function* suffixed(name: string, maxBytes = Infinity): Generator<string> {
  yield name;
  const characters = Array.from(name);
  for (let suffix = 2; suffix <= maxNameSuffix; suffix++) {
    const fits = () => Buffer.byteLength(`${characters.join("")}-${suffix}`) <= maxBytes;
    while (characters.length > 1 && !fits()) characters.pop();
    yield `${characters.join("")}-${suffix}`;
  }
}
