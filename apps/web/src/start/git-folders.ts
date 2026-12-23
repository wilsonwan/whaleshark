import type { GitFolder, GitFolders } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useOffersGitFolders } from "../projects";
import { useSource, type Project, type SessionSource } from "../sessions";

export interface FoundFolder extends GitFolder {
  name: string;
  /** Its path as a person writes it, with `~` for the home folder. */
  shown: string;
}

interface Search {
  source: SessionSource;
  found?: GitFolders;
  problem?: string;
}

const noFolders: readonly FoundFolder[] = [];

/** The Git folders on the source's computer that are no project yet, and which of them are ticked. */
export function useGitFolders(shown: boolean, projects: readonly Project[]) {
  const source = useSource();
  const asks = useOffersGitFolders() && shown;
  const [search, setSearch] = useState<Search>({ source });
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  if (search.source !== source) {
    setSearch({ source });
    setTicked(new Set());
  }
  useEffect(() => {
    if (!asks) return;
    let current = true;
    void source.findGitFolders().then((outcome) => {
      if (!current) return;
      setSearch(
        outcome.ok
          ? { source, found: outcome.value }
          : { source, problem: outcome.failure.message },
      );
    });
    return () => {
      current = false;
    };
  }, [source, asks]);

  const { found, problem } = search;
  const taken = new Set(projects.map(({ path }) => path));
  const folders = found
    ? found.folders.filter(({ path }) => !taken.has(path)).map((each) => named(each, found.home))
    : noFolders;
  return {
    folders,
    looking: asks && !found && problem === undefined,
    complete: found?.complete ?? true,
    problem,
    ticked: folders.filter(({ path }) => ticked.has(path)),
    tick: (path: string, on: boolean) => {
      setTicked((before) => {
        const after = new Set(before);
        if (on) after.add(path);
        else after.delete(path);
        return after;
      });
    },
  };
}

export type GitFolderChoice = ReturnType<typeof useGitFolders>;

function named(folder: GitFolder, home: string): FoundFolder {
  return {
    ...folder,
    name: folder.path.slice(folder.path.lastIndexOf("/") + 1),
    shown: folder.path.startsWith(`${home}/`) ? `~${folder.path.slice(home.length)}` : folder.path,
  };
}
