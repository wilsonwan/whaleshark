import { useContext, useEffect, useState } from "react";
import { SessionFolder } from "../files";
import { folderOwner, sameEntries, useSource, useFromSource, type Session } from "../sessions";

export const SessionFolderProvider = SessionFolder.Provider;

/** The path from `folder` when the path lies inside it, otherwise the path unchanged. */
export function pathInside(path: string, folder: string | null): string {
  if (!folder) return path;
  const posix = folder.startsWith("/");
  const root = folder.replace(posix ? /\/+$/ : /[\\/]+$/, "");
  const separator = path.charAt(root.length);
  if (!path.startsWith(root) || (separator !== "/" && (posix || separator !== "\\"))) return path;
  return path.slice(root.length + 1) || path;
}

/** Shows a path from the folder the open session works in, when it lies inside it. */
export function useShownPath(): (path: string) => string {
  const folder = useContext(SessionFolder);
  return (path) => pathInside(path, folder);
}

/**
  The folder a session works in: its worktree's session folder once the server tells it, or its
  project's folder. Null while a worktree's folder is not known.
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
