import { mediaTypeFor } from "@whaleshark/protocol";
import { FileCode, FileImage, FileText, Folder } from "lucide-react";
import { type ComponentType, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { PathText } from "../git";
import type { FileLinkProps } from "../markdown";
import { readSavedSetting } from "../saved-settings";
import { folderOwner, MediaFile, useFromSource } from "../sessions";
import { useToolsPaneBeside } from "../shell";
import { currentFiles, openFile, openFolder, SessionFolder, useFiles } from "./context";
import { FileDialog } from "./FileDialog";
import type { NamedFiles } from "./named";
import { validPath } from "./source";
import type { FilePictureProps } from "./Viewer";

function folderPath(name: string, folder: string | null) {
  let path = name.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const base = folder && folder.replaceAll("\\", "/").replace(/\/+$/, "") + "/";
  if (base && path.startsWith(base)) path = path.slice(base.length);
  if (validPath(path) && !/^[a-z]:\//i.test(path)) return path;
}

/** Words that open the file they name in the reply’s session folder, or plain words without one. */
export function NamedFile({
  reply,
  file,
  label,
  children,
  preview,
  Picture,
}: FileLinkProps & { reply: { session: string }; Picture: ComponentType<FilePictureProps> }) {
  const branch = useFromSource((state) => {
    const sessions = state?.sessions;
    const row = sessions?.find((candidate) => candidate.id === reply.session);
    return row && folderOwner(row, sessions).worktree?.branch;
  });
  const { store, connection } = useFiles(reply.session, branch);
  const root = useContext(SessionFolder);
  const named = store.namedFiles(reply, connection, root);
  useSyncExternalStore(named.subscribe, named.snapshot);
  const beside = useToolsPaneBeside();
  const candidate =
    beside &&
    !preview &&
    file.line === undefined &&
    named.missing(file.name) &&
    (label !== undefined || /[/\\]/.test(file.name))
      ? folderPath(file.name, root)
      : undefined;
  useEffect(() => {
    if (connection !== null) named.want(file.name, connection);
    if (candidate)
      void named.wantFolder(candidate, () => store.source.list(store.session, candidate));
  }, [named, file.name, connection, candidate, store]);
  const [opening, setOpening] = useState<{ named: NamedFiles; opener: HTMLButtonElement }>();
  if (opening && (opening.named !== named || !beside)) setOpening(undefined);
  const folder = candidate && named.isFolder(candidate) ? candidate : undefined;
  const path = named.pathOf(file.name) ?? folder;
  if (!path) return children;
  if (preview)
    return mediaTypeFor(path) ? (
      <MediaFile session={reply.session} path={path} name={path.split("/").at(-1)!} />
    ) : null;
  if (!beside) return children;
  const Icon = folder
    ? Folder
    : /\.(png|jpe?g|webp|gif|svg|ico|avif|bmp)$/i.test(path)
      ? FileImage
      : /\.(tsx?|jsx?|[cm]js|py|go|rs|kt|java|html|css|sh|json|ya?ml|cpp|c|h)$/i.test(path)
        ? FileCode
        : FileText;
  const place = file.line === undefined ? path : `${path}:${file.line}`;
  const parent = !folder && !(label ?? file.name).includes(path) && named.parentOf(path);
  const showLine =
    label !== undefined &&
    file.line !== undefined &&
    !new RegExp(`(?:#L|:)${file.line}(?!\\d)`).test(label);
  return (
    <>
      <button
        type="button"
        title={`Open ${place}`}
        onClick={(event) => {
          if (!currentFiles(store)) return;
          if (folder) openFolder(folder);
          else if (readSavedSetting("reader.fileLinks") === "pane") openFile(path, file.line);
          else setOpening({ named, opener: event.currentTarget });
        }}
        className="inline cursor-pointer text-left text-accent underline decoration-accent/40 underline-offset-2 select-text wrap-anywhere hover:decoration-accent"
      >
        <Icon aria-hidden className="mr-1 inline-block size-[1em] align-[-0.15em]" />
        {children}
        {showLine && `:${file.line}`}
        {parent && (
          <span className="text-muted">
            {" "}
            · <PathText text={parent} />
          </span>
        )}
      </button>
      {opening && (
        <FileDialog
          origin={store}
          path={path}
          line={file.line}
          opener={opening.opener}
          close={() => setOpening(undefined)}
          Picture={Picture}
        />
      )}
    </>
  );
}
