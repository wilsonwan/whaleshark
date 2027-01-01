import { createContext, useEffect, useState } from "react";
import { sameEntries, useFromSource, useSource } from "./data";
import { folderOwner, type Session } from "./model";

export const SessionFolder = createContext<string | null>(null);

/**
 * Null while a worktree’s folder is unknown.
 */
export function useSessionFolder(opened: Session): string | null {
  const source = useSource();
  const worktree = useFromSource((state) => {
    const owner = folderOwner(opened, state?.sessions);
    return owner.worktree ? [owner.id, owner.machine, owner.worktree.branch] : [];
  }, sameEntries);
  const stage = useFromSource(
    (state) => folderOwner(opened, state?.sessions).worktree?.state ?? null,
  );
  const [read, setRead] = useState<{ worktree: typeof worktree; folder: string | null }>();
  useEffect(() => {
    const [id] = worktree;
    if (!id) return;
    let active = true;
    void source.worktreeDetails(id).then((result) => {
      if (!active) return;
      if (result.ok) setRead({ worktree, folder: result.value.sessionFolder });
      else setRead((held) => (held?.worktree === worktree ? held : { worktree, folder: null }));
    });
    return () => {
      active = false;
    };
  }, [source, worktree, stage]);
  const ofProject = useFromSource((state) => {
    const { project, machine } = folderOwner(opened, state?.sessions);
    return state?.projects.find((row) => row.id === project && row.machine === machine)?.path;
  });
  if (worktree.length) return read?.worktree === worktree ? read.folder : null;
  return ofProject ?? null;
}
