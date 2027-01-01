import {
  mediaTypeFor,
  linkedFileReadFeature,
  isLinkedFilePath,
  isInsideHostFolder,
} from "@whaleshark/protocol";
import { FileCode, FileImage, FileText, Folder } from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { PathText } from "../git";
import type { FileLinkProps } from "../markdown";
import { readSavedSetting } from "../saved-settings";
import {
  hasFeature,
  useConnection,
  useFileActions,
  folderOwner,
  MediaFile,
  useFromSource,
} from "../sessions";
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

function FileButton({
  session,
  path,
  isFolder,
  outside,
  line,
  words,
  parent,
  open,
  children,
}: {
  session: string;
  path: string;
  isFolder: boolean;
  outside: boolean;
  line?: number;
  /** What the link says. A line it leaves out is added. */
  words?: string;
  parent?: string;
  open: (opener: HTMLButtonElement) => void;
  children: ReactNode;
}) {
  const actions = useFileActions(
    isFolder || outside ? undefined : { source: { session, path }, name: path.split("/").at(-1)! },
  );
  const Icon = isFolder
    ? Folder
    : /\.(png|jpe?g|webp|gif|svg|ico|avif|bmp)$/i.test(path)
      ? FileImage
      : /\.(tsx?|jsx?|[cm]js|py|go|rs|kt|java|html|css|sh|json|ya?ml|cpp|c|h)$/i.test(path)
        ? FileCode
        : FileText;
  const showLine =
    words !== undefined && line !== undefined && !new RegExp(`(?:#L|:)${line}(?!\\d)`).test(words);
  return (
    <>
      <button
        {...actions.events}
        type="button"
        title={`Open ${line === undefined ? path : `${path}:${line}`}`}
        onClick={(event) => open(event.currentTarget)}
        className="inline cursor-pointer text-left text-accent underline decoration-accent/40 underline-offset-2 select-text wrap-anywhere hover:decoration-accent"
      >
        <Icon aria-hidden className="mr-1 inline-block size-[1em] align-[-0.15em]" />
        {children}
        {showLine && <span data-reading-length={0}>:{line}</span>}
        {parent && (
          <span data-reading-length={0} className="text-muted">
            {" "}
            · <PathText text={parent} />
          </span>
        )}
      </button>
      {actions.controls}
    </>
  );
}

/** Words that open a session file or a file named by a finished answer. */
export function NamedFile({
  reply,
  file,
  label,
  children,
  preview,
  Picture,
}: FileLinkProps & {
  reply: { session: string; item?: string; answer?: boolean };
  Picture: ComponentType<FilePictureProps>;
}) {
  const branch = useFromSource((state) => {
    const sessions = state?.sessions;
    const row = sessions?.find((candidate) => candidate.id === reply.session);
    return row && folderOwner(row, sessions).worktree?.branch;
  });
  const { store, connection } = useFiles(reply.session, branch);
  const root = useContext(SessionFolder);
  const outside =
    root !== null && isLinkedFilePath(file.name) && !isInsideHostFolder(file.name, root);
  const supported = hasFeature(useConnection(), linkedFileReadFeature);
  const linkedItem =
    outside && reply.answer && supported && connection !== null ? reply.item : undefined;
  const named = store.namedFiles(reply, root);
  useSyncExternalStore(named.subscribe, named.snapshot);
  const beside = useToolsPaneBeside();
  const candidate =
    !outside &&
    beside &&
    !preview &&
    file.line === undefined &&
    named.missing(file.name) &&
    (label !== undefined || /[/\\]/.test(file.name))
      ? folderPath(file.name, root)
      : undefined;
  const isMissing = named.missingOn(file.name, connection);
  useEffect(() => {
    if (outside || connection === null) return;
    named.want(file.name, connection);
    if (candidate && isMissing)
      void named.wantFolder(candidate, connection, () =>
        store.source.list(store.session, candidate),
      );
  }, [outside, named, file.name, connection, candidate, isMissing, store]);
  const [opening, setOpening] = useState<{
    named: NamedFiles;
    path: string;
    opener: HTMLButtonElement;
    item?: string;
  }>();
  if (opening && (opening.named !== named || !beside)) setOpening(undefined);
  const folder = candidate && named.isFolder(candidate) ? candidate : undefined;
  const path = outside
    ? linkedItem && !preview
      ? file.name
      : undefined
    : (named.pathOf(file.name) ?? folder);
  if (!path && !opening) {
    if (outside && reply.answer && label !== undefined && !label.includes(file.name))
      return (
        <>
          {children} <PathText text={file.name} />
        </>
      );
    return children;
  }
  if (preview)
    return path && mediaTypeFor(path) ? (
      <MediaFile session={reply.session} path={path} name={path.split("/").at(-1)!} />
    ) : null;
  if (!beside) return children;
  return (
    <>
      {path ? (
        <FileButton
          session={reply.session}
          path={path}
          isFolder={folder !== undefined}
          outside={outside}
          line={file.line}
          words={label}
          parent={
            folder || (label ?? file.name).includes(path)
              ? undefined
              : outside
                ? path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))) || "/"
                : named.parentOf(path)
          }
          open={(opener) => {
            if (!currentFiles(store)) return;
            if (folder) openFolder(folder);
            else if (readSavedSetting("reader.fileLinks") === "pane")
              openFile(path, file.line, linkedItem);
            else setOpening({ named, path, opener, item: linkedItem });
          }}
        >
          {children}
        </FileButton>
      ) : (
        children
      )}
      {opening && (
        <FileDialog
          origin={store}
          path={opening.path}
          linkedItem={opening.item}
          line={file.line}
          opener={opening.opener}
          close={() => setOpening(undefined)}
          Picture={Picture}
        />
      )}
    </>
  );
}
