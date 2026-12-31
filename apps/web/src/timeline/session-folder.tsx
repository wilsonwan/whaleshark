import { useContext } from "react";
import { SessionFolder } from "../sessions";
export { useSessionFolder } from "../sessions";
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
