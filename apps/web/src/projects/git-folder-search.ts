import { windowsDrivePath, type GitFolder, type GitFolders } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useSource, type Outcome, type Project, type SessionSource } from "../sessions";
import { useOffersGitFolders } from "./new-folder";

export interface FoundFolder extends GitFolder {
  name: string;
  /** Its path as a person writes it: with `~` for the home folder, or as Windows writes it. */
  shown: string;
}

export interface GitFolderGroup {
  folders: readonly FoundFolder[];
  looking: boolean;
  /** False when the search ended before it had looked everywhere. */
  complete: boolean;
  problem?: string;
}

interface Search {
  source: SessionSource;
  here?: Outcome<GitFolders>;
  windows?: Outcome<GitFolders>;
}

/**
  The Git folders on the source's computer that are no project yet. Those in Windows are looked for
  once the others are known, when the server runs in Linux on Windows.
*/
export function useGitFolderSearch(shown: boolean, projects: readonly Project[]) {
  const source = useSource();
  const asks = useOffersGitFolders() && shown;
  const [search, setSearch] = useState<Search>({ source });
  if (search.source !== source) setSearch({ source });
  useEffect(() => {
    if (!asks) return;
    let current = true;
    void (async () => {
      const here = await source.findGitFolders();
      if (!current) return;
      setSearch((before) => ({ ...before, source, here }));
      if (!here.ok || !here.value.windows) return;
      const windows = await source.findGitFolders("windows");
      if (current) setSearch({ source, here, windows });
    })();
    return () => {
      current = false;
    };
  }, [source, asks]);

  const { here, windows } = search;
  const taken = new Set(projects.map(({ path }) => path));
  return {
    here: group(here, asks, taken),
    windows: group(windows, asks && here?.ok === true && here.value.windows === true, taken),
  };
}

function group(
  outcome: Outcome<GitFolders> | undefined,
  asks: boolean,
  taken: ReadonlySet<string>,
): GitFolderGroup {
  if (!outcome) return { folders: [], looking: asks, complete: true };
  if (!outcome.ok)
    return { folders: [], looking: false, complete: true, problem: outcome.failure.message };
  const { home, folders, complete } = outcome.value;
  return {
    folders: folders.filter(({ path }) => !taken.has(path)).map((each) => named(each, home)),
    looking: false,
    complete,
  };
}

export const named = (folder: GitFolder, home: string): FoundFolder => ({
  ...folder,
  name: folder.path.slice(folder.path.lastIndexOf("/") + 1),
  shown: shownPath(folder.path, home),
});

export function shownPath(path: string, home: string): string {
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  const drive = windowsDrivePath.exec(path);
  if (!drive) return path;
  return `${drive[1]!.toUpperCase()}:${path.slice(drive[0].length).replaceAll("/", "\\") || "\\"}`;
}
