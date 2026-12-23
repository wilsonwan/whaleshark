import { useState } from "react";
import { useGitFolderSearch } from "../projects";
import { useSource, type Project } from "../sessions";

/** The Git folders on the source's computer that are no project yet, and which of them are ticked. */
export function useGitFolders(shown: boolean, projects: readonly Project[]) {
  const source = useSource();
  const { here, windows } = useGitFolderSearch(shown, projects);
  const [ticks, setTicks] = useState({ source, paths: new Set<string>() as ReadonlySet<string> });
  if (ticks.source !== source) setTicks({ source, paths: new Set() });
  return {
    here,
    windows,
    ticked: [...here.folders, ...windows.folders].filter(({ path }) => ticks.paths.has(path)),
    tick: (path: string, on: boolean) => {
      setTicks((before) => {
        const paths = new Set(before.paths);
        if (on) paths.add(path);
        else paths.delete(path);
        return { ...before, paths };
      });
    },
  };
}

export type GitFolderChoice = ReturnType<typeof useGitFolders>;
