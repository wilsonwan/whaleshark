import type { MissionLibraryEntry } from "@whaleshark/protocol";
import { Check, ClipboardCopy, Download, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Lines, OpenFile, Shown, useFileView } from "../files";
import { Stage, type Zoom } from "../pictures";
import { connectionId, MediaFile, useConnection, type SessionSource } from "../sessions";
import { Button } from "../ui/Button";
import { copiedFor } from "../ui/CopyButton";
import { DialogCloseButton, DialogFrame, DialogTitle } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { KindSign } from "./FileSign";
import {
  copiesAs,
  copyFile,
  download,
  lookOf,
  maxShownText,
  pictureOf,
  readBytes,
  textIn,
  type FileOfProject,
} from "./library-read";
import { nameOf } from "./library-view";
import { amount, kindName } from "./library-words";
import { Failure } from "./rows";

type Content =
  | { kind: "reading" }
  | { kind: "picture"; url: string }
  | { kind: "text"; file: OpenFile }
  | { kind: "media" }
  | { kind: "none" }
  | { kind: "failed"; message: string };

async function readContent(file: FileOfProject, signal: AbortSignal): Promise<Content> {
  const { entry } = file;
  const look = lookOf(entry);
  if (look === "picture") return { kind: "picture", url: await pictureOf(file, signal) };
  if (look !== "text") return { kind: look };
  const bytes = await readBytes(file, signal, maxShownText);
  const isWhole = bytes.length >= entry.size;
  const text = textIn(bytes, isWhole);
  if (text === undefined) return { kind: "none" };
  const opened = new OpenFile(entry.path);
  opened.append({
    version: entry.version!,
    size: entry.size,
    start: 0,
    next: null,
    content: { kind: "text", text },
  });
  opened.truncated = !isWhole;
  return { kind: "text", file: opened };
}

/** One file of a project, large, over the page. */
export function FileLook({
  source,
  mission,
  entry,
  entries,
  onOpenNew,
  opener,
  onClose,
}: {
  source: SessionSource;
  mission: string;
  /** The file as it was when it was opened. */
  entry: MissionLibraryEntry;
  /** What the project shows now. */
  entries: readonly MissionLibraryEntry[] | undefined;
  onOpenNew: (entry: MissionLibraryEntry) => void;
  /** What gets the focus back. */
  opener: () => HTMLElement | null;
  onClose: () => void;
}) {
  const connection = connectionId(useConnection());
  const file = useMemo(() => ({ source, mission, entry }), [source, mission, entry]);
  const [content, setContent] = useState<Content>({ kind: "reading" });
  const [attempt, tryAgain] = useReducer((count: number) => count + 1, 0);
  const isRead = content.kind !== "reading" && content.kind !== "failed";
  useEffect(() => {
    if (isRead || connection === null) return;
    const left = new AbortController();
    readContent(file, left.signal).then(
      (read) => !left.signal.aborted && setContent(read),
      (problem: unknown) => {
        if (!left.signal.aborted)
          setContent({ kind: "failed", message: (problem as Error).message });
      },
    );
    return () => left.abort();
  }, [file, connection, attempt, isRead]);

  const name = nameOf(entry.path);
  const newer =
    entry.removedAt === null && entries && !entries.some(({ id }) => id === entry.id)
      ? (entries.find(({ path, kind }) => path === entry.path && kind === "file") ?? null)
      : undefined;
  const popup = useRef<HTMLDivElement>(null);
  return (
    <DialogFrame
      open
      onOpenChange={(open) => !open && onClose()}
      ref={popup}
      initialFocus={popup}
      finalFocus={() => opener() ?? true}
      className="top-1/2 left-1/2 h-[calc(100dvh-2rem)] w-[min(60rem,calc(100vw-2rem))] -translate-1/2 overflow-hidden"
    >
      <Bar file={file} name={name} />
      {newer !== undefined && (
        <div role="status" className="flex flex-wrap items-center gap-2 px-4 pb-2 text-small">
          {newer ? "This file was replaced by a newer one." : "This file was removed."}
          {newer && (
            <Button size="small" onClick={() => onOpenNew(newer)}>
              Open the new one
            </Button>
          )}
        </div>
      )}
      <Body
        file={file}
        name={name}
        content={content}
        isOffline={connection === null}
        tryAgain={() => {
          setContent({ kind: "reading" });
          tryAgain();
        }}
      />
    </DialogFrame>
  );
}

function Bar({ file, name }: { file: FileOfProject; name: string }) {
  const copy = useWork(() => copyFile(file));
  const save = useWork(() => download(file));
  const copies = copiesAs(file.entry);
  return (
    <>
      <div className="flex min-w-0 items-center gap-1 py-2 pr-2 pl-4">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <DialogTitle className="min-w-0 truncate text-ui font-medium">
            <bdi>
              <Revealed text={name} />
            </bdi>
          </DialogTitle>
          <span className="shrink-0 text-small text-muted">{amount(file.entry.size)}</span>
        </div>
        {copies && (
          <WorkButton
            label={`Copy the ${copies}`}
            done="Copied"
            icon={<ClipboardCopy />}
            work={copy}
          />
        )}
        <WorkButton label="Download" done="Saved" icon={<Download />} work={save} />
        <DialogCloseButton />
      </div>
      {(copy.problem || save.problem) && (
        <div className="px-4 pb-2">
          <Failure>{copy.problem || save.problem}</Failure>
        </div>
      )}
    </>
  );
}

function useWork(run: () => Promise<void>) {
  const [state, setState] = useState<"ready" | "busy" | "done">("ready");
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (state !== "done") return;
    const timer = setTimeout(() => setState("ready"), copiedFor);
    return () => clearTimeout(timer);
  }, [state]);
  const begin = async () => {
    if (state === "busy") return;
    setState("busy");
    setProblem("");
    try {
      await run();
      setState("done");
    } catch (reason) {
      setState("ready");
      setProblem(reason instanceof Error ? reason.message : "That did not work.");
    }
  };
  return { state, problem, begin };
}

function WorkButton({
  label,
  done,
  icon,
  work: { state, begin },
}: {
  label: string;
  done: string;
  icon: ReactNode;
  work: ReturnType<typeof useWork>;
}) {
  return (
    <>
      <IconButton
        label={state === "done" ? done : label}
        icon={
          state === "busy" ? (
            <LoaderCircle className="motion-safe:animate-spin" />
          ) : state === "done" ? (
            <Check />
          ) : (
            icon
          )
        }
        aria-busy={state === "busy"}
        onClick={() => void begin()}
      />
      <span role="status" className="sr-only">
        {state === "done" ? done : ""}
      </span>
    </>
  );
}

function Body({
  file,
  name,
  content,
  isOffline,
  tryAgain,
}: {
  file: FileOfProject;
  name: string;
  content: Content;
  isOffline: boolean;
  tryAgain: () => void;
}) {
  const { entry, mission } = file;
  const none = <NotShown file={file} />;
  switch (content.kind) {
    case "reading":
      return (
        <Middle>
          {isOffline ? (
            "Disconnected."
          ) : (
            <LoaderCircle
              role="img"
              aria-label="Loading the file"
              className="size-6 text-muted motion-safe:animate-spin"
            />
          )}
        </Middle>
      );
    case "failed":
      return (
        <Middle>
          <p role="alert">
            <Revealed text={content.message} />
          </p>
          <Button onClick={tryAgain}>Try again</Button>
        </Middle>
      );
    case "picture":
      return <Picture url={content.url} name={name} />;
    case "text":
      return <Text key={entry.id} file={content.file} />;
    case "media":
      return (
        <Middle>
          <MediaFile
            mission={mission}
            file={entry.id}
            name={name}
            version={entry.version ?? undefined}
            otherwise={none}
          />
        </Middle>
      );
    case "none":
      return none;
  }
}

function Middle({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-6 text-ui">
      {children}
    </div>
  );
}

function NotShown({ file }: { file: FileOfProject }) {
  const save = useWork(() => download(file));
  return (
    <Middle>
      <span className="text-muted [&_svg]:size-10 [&_svg]:stroke-[1.25]">
        <KindSign entry={file.entry} />
      </span>
      <p className="text-center">
        {kindName(file.entry)}, {amount(file.entry.size)}
        <br />
        <span className="text-muted">It cannot be shown here.</span>
      </p>
      <Button
        icon={<Download />}
        disabled={save.state === "busy"}
        onClick={() => void save.begin()}
      >
        Download
      </Button>
      <Failure>{save.problem}</Failure>
    </Middle>
  );
}

function Picture({ url, name }: { url: string; name: string }) {
  const [zoom, setZoom] = useState<Zoom | null>(null);
  return (
    <div className="relative min-h-0 flex-1">
      <Stage url={url} name={`Picture, ${name}`} zoom={zoom} setZoom={setZoom} />
    </div>
  );
}

function Text({ file }: { file: OpenFile }) {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const store = useMemo(
    () => ({
      more: () => {},
      showRaw: (raw: boolean) => {
        file.raw = raw;
        redraw();
      },
    }),
    [file],
  );
  const { control, shown } = useFileView(file, store);
  const isRawOnly = shown === "svg" || (file.truncated && /\.html?$/i.test(file.path));
  return (
    <>
      {(control || file.truncated) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2 text-small text-muted">
          {!isRawOnly && control}
          {file.truncated &&
            `This is the first ${amount(maxShownText)}. The rest is in the download.`}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col border-t border-line px-2 text-ui">
        {shown && shown !== "svg" && !isRawOnly ? (
          <Shown file={file} store={store} format={shown} quotable={false} />
        ) : (
          <Lines file={file} store={store} quotable={false} />
        )}
      </div>
    </>
  );
}
