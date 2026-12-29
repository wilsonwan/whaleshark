import { Check, ClipboardCopy, Download, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useReducer, useState, type ReactNode } from "react";
import { Lines, OpenFile, Shown, useFileView } from "../files";
import { Stage, type Zoom } from "../pictures";
import { connectionId, type Failure as Failed, MediaFile, useConnection } from "../sessions";
import { Button } from "../ui/Button";
import { copiedFor } from "../ui/CopyButton";
import { DialogTitle } from "../ui/Dialog";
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
  ReadError,
  textIn,
  type FileFacts,
  type ReadableFile,
} from "./library-read";
import { nameOf } from "./library-view";
import { amount, kindName } from "./library-words";
import { Failure } from "./rows";

type Content =
  | { kind: "picture"; url: string }
  | { kind: "text"; file: OpenFile }
  | { kind: "media" }
  | { kind: "none" };

type Reading =
  | { kind: "reading" }
  | { kind: "read"; entry: FileFacts; content: Content }
  | { kind: "failed"; failure: Failed };

async function readContent(file: ReadableFile, signal: AbortSignal): Promise<Content> {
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

/** What a file holds, under a bar with its name. Give what stays the same as the same objects. */
export function FileLook({
  source,
  media,
  path,
  entry,
  find,
  notice,
  whenFailed,
  children,
}: Pick<ReadableFile, "source" | "media"> & {
  path: string;
  /** What is known of the file. Without it, `find` reads it, each time before the content. */
  entry?: FileFacts;
  find?: (signal: AbortSignal) => Promise<FileFacts>;
  /** What stands between the bar and the file. */
  notice?: ReactNode;
  /** What stands in place of a reason and "Try again", or nothing for those. */
  whenFailed?: (failure: Failed) => ReactNode;
  /** The last buttons of the bar. */
  children: ReactNode;
}) {
  const connection = connectionId(useConnection());
  const [reading, setReading] = useState<Reading>({ kind: "reading" });
  const [attempt, tryAgain] = useReducer((count: number) => count + 1, 0);
  const isRead = reading.kind === "read";
  useEffect(() => {
    if (isRead || connection === null) return;
    const left = new AbortController();
    const read = async (): Promise<Reading> => {
      const found = entry ?? (await find!(left.signal));
      const content = await readContent({ source, media, entry: found }, left.signal);
      return { kind: "read", entry: found, content };
    };
    read().then(
      (read) => !left.signal.aborted && setReading(read),
      (problem: unknown) => {
        if (left.signal.aborted) return;
        const failure =
          problem instanceof ReadError ? problem.failure : { message: (problem as Error).message };
        setReading({ kind: "failed", failure });
      },
    );
    return () => left.abort();
  }, [source, media, entry, find, connection, attempt, isRead]);

  const name = nameOf(path);
  const known = reading.kind === "read" ? reading.entry : entry;
  const file = useMemo(() => known && { source, media, entry: known }, [source, media, known]);
  return (
    <>
      <Bar file={file} name={name}>
        {children}
      </Bar>
      {notice}
      {file && reading.kind === "read" ? (
        <Body file={file} name={name} content={reading.content} />
      ) : (
        <Middle>
          {connection === null ? (
            "Disconnected."
          ) : reading.kind !== "failed" ? (
            <LoaderCircle
              role="img"
              aria-label="Loading the file"
              className="size-6 text-muted motion-safe:animate-spin"
            />
          ) : (
            whenFailed?.(reading.failure) || (
              <>
                <p role="alert">
                  <Revealed text={reading.failure.message} />
                </p>
                <Button
                  onClick={() => {
                    setReading({ kind: "reading" });
                    tryAgain();
                  }}
                >
                  Try again
                </Button>
              </>
            )
          )}
        </Middle>
      )}
    </>
  );
}

function Bar({
  file,
  name,
  children,
}: {
  file: ReadableFile | undefined;
  name: string;
  children: ReactNode;
}) {
  const copy = useWork(() => copyFile(file!));
  const save = useWork(() => download(file!));
  const copies = file && copiesAs(file.entry);
  return (
    <>
      <div className="flex min-w-0 items-center gap-1 py-2 pr-2 pl-4">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <DialogTitle className="min-w-0 truncate text-ui font-medium">
            <bdi>
              <Revealed text={name} />
            </bdi>
          </DialogTitle>
          {file && (
            <span className="shrink-0 text-small text-muted">{amount(file.entry.size)}</span>
          )}
        </div>
        {copies && (
          <WorkButton
            label={`Copy the ${copies}`}
            done="Copied"
            icon={<ClipboardCopy />}
            work={copy}
          />
        )}
        {file && <WorkButton label="Download" done="Saved" icon={<Download />} work={save} />}
        {children}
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

function Body({ file, name, content }: { file: ReadableFile; name: string; content: Content }) {
  const { media, entry } = file;
  const none = <NotShown file={file} />;
  switch (content.kind) {
    case "picture":
      return <Picture url={content.url} name={name} />;
    case "text":
      return <Text key={JSON.stringify(media)} file={content.file} />;
    case "media":
      return (
        <Middle>
          <MediaFile {...media} name={name} version={entry.version ?? undefined} otherwise={none} />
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

function NotShown({ file }: { file: ReadableFile }) {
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
