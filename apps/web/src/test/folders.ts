interface Folder {
  kind: "folder";
  entries: Record<string, Folder>;
}

const folder = (entries: Folder["entries"] = {}): Folder => ({ kind: "folder", entries });

/** A computer whose home folder holds one ordinary folder, and these repositories in `code`. */
export function treeWith(...repositories: string[]) {
  const code = folder(
    Object.fromEntries(repositories.map((name) => [name, folder({ ".git": folder() })])),
  );
  return {
    home: "/home/ada",
    root: folder({ home: folder({ ada: folder({ Music: folder(), code }) }) }),
  };
}
