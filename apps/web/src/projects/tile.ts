export const projectColours = 12;

/**
  The number of the `--project-…` colour of a project, from 1 to 12, and the letter on its tile.
  The Android app picks the same: the hash is that of `String.hashCode()`, read as unsigned.
*/
export function projectTile(name: string): { colour: number; letter: string } {
  let hash = 0;
  for (let index = 0; index < name.length; index++)
    hash = (Math.imul(hash, 31) + name.charCodeAt(index)) >>> 0;
  const first = /[\p{L}\p{N}]/u.exec(name)?.[0] ?? Array.from(name)[0] ?? "";
  return {
    colour: (hash % projectColours) + 1,
    letter: Array.from(first.toUpperCase())[0] ?? "",
  };
}
