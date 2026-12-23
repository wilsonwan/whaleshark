interface Folder {
  kind: "folder";
  entries: Record<string, Folder>;
}

const folder = (entries: Folder["entries"] = {}): Folder => ({ kind: "folder", entries });

/** The same computer in Linux on Windows, with these repositories in `source\repos` of Windows. */
export function windowsTreeWith(inLinux: string[], inWindows: string[]) {
  const { home, root } = treeWith(...inLinux);
  const repos = folder(
    Object.fromEntries(inWindows.map((name) => [name, folder({ ".git": folder() })])),
  );
  const ada = folder({ source: folder({ repos }) });
  root.entries.mnt = folder({ c: folder({ Users: folder({ ada }) }) });
  return { home, root };
}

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
