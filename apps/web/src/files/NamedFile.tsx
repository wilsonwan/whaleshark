import { mediaTypeFor } from "@whaleshark/protocol";
import { FileCode, FileImage, FileText } from "lucide-react";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { FileLinkProps } from "../markdown";
import { folderOwner, MediaFile, useSource } from "../sessions";
import { useToolsPaneBeside } from "../shell";
import { openFile, useFiles } from "./context";

/** Words that open the file they name in the reply’s session folder, or plain words without one. */
export function NamedFile({
  reply,
  file,
  children,
  preview,
}: FileLinkProps & { reply: { session: string } }) {
  const source = useSource();
  const branch = useSyncExternalStore(source.subscribe, () => {
    const sessions = source.getState()?.sessions;
    const row = sessions?.find((candidate) => candidate.id === reply.session);
    return row && folderOwner(row, sessions).worktree?.branch;
  });
  const { store, connection } = useFiles(reply.session, branch);
  const named = store.namedFiles(reply);
  const path = useSyncExternalStore(
    named.subscribe,
    useCallback(() => named.pathOf(file.name), [named, file.name]),
  );
  const beside = useToolsPaneBeside();
  useEffect(() => {
    if (connection !== null) named.want(file.name, connection);
  }, [named, file.name, connection]);
  if (path === null) return children;
  if (preview)
    return mediaTypeFor(path) ? (
      <MediaFile session={reply.session} path={path} name={path.split("/").at(-1)!} />
    ) : null;
  if (!beside) return children;
  const Icon = /\.(png|jpe?g|webp|gif|svg|ico|avif|bmp)$/i.test(path)
    ? FileImage
    : /\.(tsx?|jsx?|[cm]js|py|go|rs|kt|java|html|css|sh|json|ya?ml|cpp|c|h)$/i.test(path)
      ? FileCode
      : FileText;
  const place = file.line === undefined ? path : `${path}:${file.line}`;
  return (
    <button
      type="button"
      title={`Open ${place}`}
      onClick={() => openFile(path, file.line)}
      className="inline cursor-pointer text-left text-accent underline decoration-accent/40 underline-offset-2 select-text wrap-anywhere hover:decoration-accent"
    >
      <Icon aria-hidden className="mr-1 inline-block size-[1em] align-[-0.15em]" />
      {children}
    </button>
  );
}
