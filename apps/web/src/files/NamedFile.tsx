import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { FileLinkProps } from "../markdown";
import { openFile, useFiles } from "./context";

/** Words that open the file they name in the folder of `session`, or plain words without one. */
export function NamedFile({ session, file, children }: FileLinkProps & { session: string }) {
  const { store, connection } = useFiles(session);
  const { named } = store;
  const path = useSyncExternalStore(
    named.subscribe,
    useCallback(() => named.pathOf(file.name), [named, file.name]),
  );
  useEffect(() => {
    if (connection !== null) named.want(file.name, connection);
  }, [named, file.name, connection]);
  if (path === null) return children;
  const place = file.line === undefined ? path : `${path}:${file.line}`;
  return (
    <button
      type="button"
      title={`Open ${place}`}
      onClick={() => openFile(path, file.line)}
      className="inline cursor-pointer text-left text-accent underline decoration-accent/40 underline-offset-2 select-text wrap-anywhere hover:decoration-accent"
    >
      {children}
    </button>
  );
}
