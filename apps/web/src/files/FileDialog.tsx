import { FolderOpen, PanelRightOpen } from "lucide-react";
import {
  type ComponentType,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { PathText, plainText, splitPath } from "../git";
import { Button } from "../ui/Button";
import { DialogCloseButton, DialogFrame, DialogTitle } from "../ui/Dialog";
import { ScrollRootContext } from "../ui/keep-in-place";
import { MoveToFiles, currentFiles, openFile, SessionFolder, viewerTarget } from "./context";
import { FilesStore, Transfers } from "./store";
import { type FilePictureProps, Viewer } from "./Viewer";

export function FileDialog({
  origin,
  path,
  linkedItem,
  line,
  opener,
  close,
  Picture,
}: {
  origin: FilesStore;
  path: string;
  linkedItem?: string;
  line?: number;
  opener: HTMLButtonElement;
  close: () => void;
  Picture: ComponentType<FilePictureProps>;
}) {
  const folder = useContext(SessionFolder);
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const transferred = useRef(false);
  const [reader] = useState(() => {
    const store = new FilesStore(origin.source, origin.session, new Transfers());
    store.open(path, line, linkedItem);
    return store;
  });
  useSyncExternalStore(reader.subscribe, reader.snapshot);
  useLayoutEffect(() => reader.attach("file"), [reader]);
  const focusText = () =>
    body.current?.querySelector<HTMLElement>("[data-reading-area]")?.focus({ preventScroll: true });
  useLayoutEffect(() => {
    if (title.current && title.current.ownerDocument.activeElement === title.current) focusText();
  });
  const transfer = () => {
    if (currentFiles(origin)) {
      transferred.current = true;
      openFile(path, line, linkedItem);
    }
    close();
  };
  return (
    <DialogFrame
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      initialFocus={title}
      finalFocus={() =>
        transferred.current ? (viewerTarget() ?? false) : opener.isConnected && opener
      }
      className="top-1/2 left-1/2 h-[850px] max-h-[calc(100dvh-32px)] w-[1020px] max-w-[calc(100vw-32px)] -translate-1/2 gap-3 overflow-hidden p-4"
    >
      <div className="flex shrink-0 items-center gap-2">
        <DialogTitle
          ref={title}
          onFocus={focusText}
          className="min-w-0 flex-1 truncate px-1 text-title"
        >
          <PathText text={splitPath(path).name} />
          {line !== undefined && <span className="text-muted">:{line}</span>}
        </DialogTitle>
        <Button icon={<PanelRightOpen />} onClick={transfer}>
          Open in Files
        </Button>
        <DialogCloseButton />
      </div>
      <div
        ref={body}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto overscroll-contain"
      >
        {!linkedItem && (
          <div className="flex items-start gap-2 px-1 text-small text-muted">
            <FolderOpen aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="sr-only">Session folder</span>
            {folder ? (
              <span className="select-text wrap-anywhere" title={plainText(folder)}>
                <PathText text={folder} />
              </span>
            ) : (
              "Session folder unavailable"
            )}
          </div>
        )}
        <ScrollRootContext value={null}>
          <MoveToFiles value={transfer}>
            <Viewer
              store={reader}
              file={reader.file!}
              session={reader.session}
              Picture={Picture}
              inDialog
            />
          </MoveToFiles>
        </ScrollRootContext>
      </div>
    </DialogFrame>
  );
}
