import { createContext, useContext, useEffect, useState } from "react";
import { folderOwner, useSource, useFromSource, type Session } from "../sessions";

const FolderContext = createContext<string | null>(null);

export const SessionFolderProvider = FolderContext.Provider;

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
  const folder = useContext(FolderContext);
  return (path) => pathInside(path, folder);
}

/**
  The folder a session works in: its worktree's session folder once the server tells it, or its
  project's folder. Null while a worktree's folder is not known.
*/
export function useSessionFolder(opened: Session): string | null {
  const source = useSource();
  const inWorktree = useFromSource((state) => {
    const owner = folderOwner(opened, state?.sessions);
    return owner.worktree ? owner.id : null;
  });
  const [read, setRead] = useState<{ id: string; folder: string | null } | null>(null);
  useEffect(() => {
    if (inWorktree === null) return;
    let active = true;
    void source.worktreeDetails(inWorktree).then((result) => {
      if (active)
        setRead({ id: inWorktree, folder: result.ok ? result.value.sessionFolder : null });
    });
    return () => {
      active = false;
    };
  }, [source, inWorktree]);
  const ofProject = useFromSource((state) => {
    const { project, machine } = folderOwner(opened, state?.sessions);
    return state?.projects.find((row) => row.id === project && row.machine === machine)?.path;
  });
  if (inWorktree !== null) return read?.id === inWorktree ? read.folder : null;
  return ofProject ?? null;
}
