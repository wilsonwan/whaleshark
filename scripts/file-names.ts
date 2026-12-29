import { posix } from "node:path";

const sourceEnding = /\.(?:ts|tsx|js|mjs|kt)$/;

function namesOf(file: string) {
  const names = [file];
  for (let folder = posix.dirname(file); folder !== "."; folder = posix.dirname(folder))
    names.push(folder);
  return names;
}

/**
 * The groups of paths that a file system without regard to case, such as that of Windows, cannot
 * tell apart: the files and their folders, and the source modules as an import without an ending
 * names them. Paths use `/`. Each group and the list of them are sorted.
 */
export function findCaseClashes(files: readonly string[]): string[][] {
  const spellings = new Map<string, Map<string, string>>();
  const add = (kind: string, name: string, path: string) => {
    const key = kind + name.toLowerCase();
    const known = spellings.get(key) ?? new Map<string, string>();
    spellings.set(key, known.set(name, path));
  };
  for (const file of files) {
    for (const name of namesOf(file)) add("path ", name, name);
    if (sourceEnding.test(file)) add("module ", file.replace(sourceEnding, ""), file);
  }
  const clashes = [...spellings.values()]
    .filter((names) => names.size > 1)
    .map((names) => [...names.values()].sort());
  return [...new Map(clashes.map((clash) => [clash.join("\n"), clash])).values()].sort((a, b) =>
    a[0]! < b[0]! ? -1 : 1,
  );
}
