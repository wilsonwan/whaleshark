import { mediaTypeFor } from "@whaleshark/protocol";
import { MediaFile, useConnection, useFileActions } from "../sessions";
import { Clock } from "lucide-react";
import { Copy } from "lucide-react";
import {
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { FileReview, LinePlace } from "../changes";
import { languageForPath } from "../diff";
import { hiddenDiffText } from "../git/model";
import { plainText } from "../git/paths";
import { PathText } from "../git/PathText";
import { highlight, highlightedNow } from "../markdown";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { fileSize, lineHeight, type OpenFile } from "./document";
import { failureText } from "./failure";
import { useCopyContents } from "./copy-contents";
import { readingArea } from "./reading-area";
import { Shown, useFileView } from "./Shown";
import { FileText } from "./FileText";
import type { FilesStore } from "./store";
import { Pdf } from "./PdfReader";
import { isPdf, pdfConnection } from "./pdf";
import { LoadBar } from "./LoadBar";
import { boxHeight, endsEarly, placeAfter, placeOf } from "./scrolling";
import { UpdateAfter } from "../connection";

export const complete = (file: OpenFile) =>
  file.kind === "text" &&
  file.version !== undefined &&
  file.next === null &&
  !file.loading &&
  !file.failure &&
  !file.changed &&
  !file.truncated;

const isQuotable = (file: OpenFile) =>
  /\.(?:md|markdown|mdown|mkd)$/i.test(file.path) && complete(file);

export function filePassage(file: OpenFile, first: number, last: number): LinePlace | null {
  const start = Math.min(first, last);
  const line = Math.max(first, last);
  if (!complete(file) || start < 1 || line > file.lines) return null;
  return {
    origin: "file",
    side: "new",
    at: String(line),
    line,
    startLine: start === line ? undefined : start,
    code: Array.from({ length: line - start + 1 }, (_, i) => file.visibleLine(start + i)).join(
      "\n",
    ),
  };
}

function NumberedFile({
  review: { comments, finish },
  ...props
}: React.ComponentProps<typeof Lines> & { review: FileReview }) {
  const { file } = props;
  const open = useSyncExternalStore(comments.subscribe, comments.draft);
  const selected =
    open?.origin &&
    open.path === file.path &&
    open.line !== null &&
    filePassage(file, open.startLine ?? open.line, open.line)?.code === open.code
      ? open
      : null;
  return (
    <Lines
      {...props}
      selected={selected}
      choose={
        complete(file)
          ? (number, extend) =>
              finish(() => {
                const place = filePassage(file, number, number);
                if (!place) return;
                comments.choose(file.path, place, extend, (anchor) =>
                  selected &&
                  anchor.line &&
                  anchor.line <= file.lines &&
                  file.visibleLine(anchor.line) === anchor.code
                    ? filePassage(file, anchor.line, number)
                    : null,
                );
              })
          : undefined
      }
    />
  );
}

/** How long the box rests before it is moved to where the file is. */
const restAfter = 150;

/** The text of a file with its line numbers and colours. */
export function Lines({
  file,
  store,
  quotable,
  selected,
  choose,
  inDialog = false,
  onEnd,
}: {
  file: OpenFile;
  store: Pick<FilesStore, "more">;
  quotable: boolean;
  selected?: LinePlace | null;
  choose?: (number: number, extend: boolean) => void;
  inDialog?: boolean;
  /** Says whether the last line is in sight. */
  onEnd?: (isInSight: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drawn = useRef<OpenFile>(undefined);
  const left = useRef(0);
  const [height, setHeight] = useState(400);
  const [, redraw] = useState(0);
  const settling = useRef<ReturnType<typeof setTimeout>>(undefined);
  const extent = { full: file.lines * lineHeight, view: height };
  const { scroll, top } =
    file.placed?.scroll === file.scroll ? file.placed : placeOf(file.scroll, extent);
  const first = Math.max(0, Math.floor(scroll / lineHeight) - 10);
  const end = Math.min(file.lines, Math.ceil((scroll + height) / lineHeight) + 10);
  const isEndInSight = scroll + height > (file.lines - 0.5) * lineHeight;
  const lines = Array.from({ length: end - first }, (_, i) => file.visibleLine(first + i + 1));
  const lang = file.large ? null : languageForPath(file.path);
  const text = lang ? lines.join("\n") : "";
  const tokens = lang ? highlightedNow(lang, text) : null;
  useEffect(() => {
    if (!lang || tokens !== undefined) return;
    let active = true;
    void highlight(lang, text).then(() => {
      if (active) redraw((n) => n + 1);
    });
    return () => {
      active = false;
    };
  }, [lang, text, tokens]);
  useLayoutEffect(() => {
    const box = ref.current!;
    const resize = () => setHeight(box.clientHeight || 400);
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const box = ref.current!;
    // Writing a scroll position, even the same one, ends the browser's own smooth scrolling.
    const isOther = drawn.current !== file;
    drawn.current = file;
    if ((isOther || file.placed?.scroll !== file.scroll) && box.scrollTop !== top)
      box.scrollTop = top;
    if (isOther || left.current !== file.left) box.scrollLeft = left.current = file.left;
    const moved = box.clientHeight ? box.scrollTop - top : 0;
    file.scroll = scroll + moved;
    file.placed = { scroll: file.scroll, top: top + moved };
    if (end >= file.lines) store.more();
  }, [file, scroll, top, file.left, file.lines, end, store, file.loading, file.rest]);
  useLayoutEffect(() => onEnd?.(isEndInSight), [onEnd, isEndInSight]);
  useEffect(() => () => clearTimeout(settling.current), []);
  const settle = () => {
    file.placed = undefined;
    redraw((n) => n + 1);
  };
  return (
    <div
      ref={ref}
      data-file-lines=""
      data-reading-area=""
      {...(inDialog && readingArea(file.path))}
      className="-outline-offset-2 min-h-0 flex-1 overflow-auto overscroll-contain"
      onScroll={(event) => {
        const box = event.currentTarget;
        const before = file.placed ?? { scroll, top };
        if (Math.abs(box.scrollTop - before.top) >= 1) file.follows = false;
        file.placed = placeAfter(before, box.scrollTop, extent, window.devicePixelRatio);
        file.scroll = file.placed.scroll;
        file.left = left.current = box.scrollLeft;
        clearTimeout(settling.current);
        if (endsEarly(file.placed, extent)) return settle();
        if (boxHeight(extent) < extent.full) settling.current = setTimeout(settle, restAfter);
        redraw((n) => n + 1);
      }}
    >
      <code
        data-quote-body={quotable ? "" : undefined}
        data-quote-file={quotable ? file.path : undefined}
        className="block w-max min-w-full font-code text-code whitespace-pre select-text"
        style={{
          height: boxHeight(extent),
          paddingTop: first * lineHeight + top - scroll,
          lineHeight: lineHeight + "px",
        }}
        data-highlighted={tokens ? "" : undefined}
      >
        {lines.map((line, index) => {
          const number = first + index + 1;
          const hit = file.match(number);
          const marked =
            selected?.line &&
            number >= (selected.startLine ?? selected.line) &&
            number <= selected.line;
          const gutter =
            "sticky left-0 mr-3 inline-block min-w-14 bg-fill pr-2 text-right text-subtle select-none before:content-[attr(data-number)]";
          const colour = tokens?.[index];
          return (
            <div
              key={number}
              data-line={number}
              aria-current={file.marked === number ? "location" : undefined}
              data-selected={marked || undefined}
              className="pr-4 aria-[current=location]:bg-accent-soft data-selected:bg-accent-soft"
              style={{ height: lineHeight }}
            >
              {choose ? (
                <button
                  type="button"
                  aria-label={`Select line ${number}`}
                  data-number={number}
                  className={cx(gutter, "cursor-pointer hover:bg-hover hover:text-primary")}
                  onClick={(event) => choose(number, event.shiftKey)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    if (!event.repeat && !event.nativeEvent.isComposing)
                      choose(number, event.shiftKey);
                  }}
                />
              ) : (
                <span aria-hidden data-number={number} className={gutter} />
              )}
              {colour && !hit && colour.map((t) => t.content).join("") === line ? (
                colour.map((token, i) => (
                  <span key={i} className={token.className}>
                    <FileText text={token.content} />
                  </span>
                ))
              ) : (
                <FileText text={line} hit={hit} />
              )}
            </div>
          );
        })}
      </code>
    </div>
  );
}

function RawFallback({ store }: { store: FilesStore }) {
  useLayoutEffect(() => store.showRaw(true), [store]);
  return null;
}

export interface FilePictureProps {
  session: string;
  path: string;
  version: string;
  /** Stands in its place when it cannot be shown. */
  otherwise: ReactNode;
}

const typing = "input, textarea, select, [contenteditable]";

function endKey({
  key,
  target,
  ...held
}: KeyboardEvent<HTMLElement>): "first" | "last" | undefined {
  if (held.altKey || held.shiftKey || (target as Element).closest(typing)) return;
  if (held.ctrlKey && !held.metaKey)
    return key === "End" ? "last" : key === "Home" ? "first" : undefined;
  if (held.metaKey && !held.ctrlKey)
    return key === "ArrowDown" ? "last" : key === "ArrowUp" ? "first" : undefined;
}

const isPictureName = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path);

export function Viewer({
  file,
  store,
  session,
  Picture,
  review,
  inDialog = false,
}: {
  file: OpenFile;
  store: FilesStore;
  session: string;
  Picture: ComponentType<FilePictureProps>;
  review?: FileReview;
  inDialog?: boolean;
}) {
  const actions = useFileActions(
    file.linkedItem
      ? undefined
      : {
          source: { session, path: file.path },
          name: file.path.split("/").at(-1)!,
          version: file.version,
        },
  );
  const [copyFailed, setCopyFailed] = useState(false);
  const [isEndInSight, setEndInSight] = useState(false);
  const { control, shown } = useFileView(file, store, !inDialog);
  const contents = useCopyContents(file, store);
  const connection = useConnection();
  const pdf =
    !file.linkedItem && isPdf(file.path) && file.version !== undefined && pdfConnection(connection);
  const isLines = !pdf && file.kind === "text" && file.version !== undefined && !shown;
  const hasBar = isLines && !file.fitsInMemory;
  const isOldPage = shown === "html" && file.changed;
  useLayoutEffect(() => {
    if (isOldPage) store.reload();
  }, [isOldPage, store]);
  const hidden =
    file.kind === "text" ? null : (
      <p className="px-2">
        {(inDialog || file.linkedItem) && file.kind === "binary"
          ? "This binary file has no preview."
          : hiddenDiffText[file.kind]}
      </p>
    );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(file.path);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  };
  const content =
    file.kind !== "text" ? (
      file.kind === "binary" &&
      !file.linkedItem &&
      file.version !== undefined &&
      isPictureName(file.path) ? (
        <Picture
          key={file.version}
          session={session}
          path={file.path}
          version={file.version}
          otherwise={hidden}
        />
      ) : (
        hidden
      )
    ) : file.version === undefined ? null : shown === "svg" ? (
      <Picture
        key={file.version}
        session={session}
        path={file.path}
        version={file.version}
        otherwise={<RawFallback store={store} />}
      />
    ) : shown ? (
      <Shown
        file={file}
        store={store}
        format={shown}
        quotable={isQuotable(file)}
        inDialog={inDialog}
      />
    ) : (
      <>
        {file.large ? <p className="px-2 text-muted">Too large to highlight</p> : null}
        {hasBar ? <LoadBar file={file} store={store} isEndInSight={isEndInSight} /> : null}
        {review ? (
          <NumberedFile
            review={review}
            file={file}
            store={store}
            quotable={isQuotable(file)}
            onEnd={setEndInSight}
          />
        ) : (
          <Lines
            file={file}
            store={store}
            quotable={isQuotable(file)}
            inDialog={inDialog}
            onEnd={setEndInSight}
          />
        )}
      </>
    );
  return (
    <section
      aria-label={plainText(file.path)}
      onContextMenu={actions.events.onContextMenu}
      data-file-viewer={inDialog ? undefined : ""}
      tabIndex={0}
      onKeyDown={(event) => {
        actions.events.onKeyDown?.(event);
        const to = isLines && !event.defaultPrevented && endKey(event);
        if (!to) return;
        event.preventDefault();
        if (to === "last") store.toEnd();
        else store.toStart();
      }}
      className={cx(
        "@container flex flex-[2] flex-col text-small",
        inDialog ? "min-h-48" : "min-h-0",
      )}
    >
      {file.linkedItem && (
        <p className="px-2 py-1 font-medium">Read only · Outside the session folder</p>
      )}
      <div
        className={cx(
          "action-row flex items-center gap-2 rounded-card bg-fill px-2 py-1",
          (inDialog || file.linkedItem) && "flex-wrap",
        )}
      >
        <strong
          title={plainText(file.path)}
          className={cx(
            "min-w-0 flex-1",
            inDialog || file.linkedItem
              ? "max-h-24 overflow-auto select-text wrap-anywhere @max-[28rem]:basis-full"
              : "truncate",
          )}
        >
          <PathText text={file.path} />
        </strong>
        {control}
        {copyFailed ? "Could not copy path" : null}
        {file.crlf ? "CRLF" : null}
        {file.version !== undefined ? (
          <span className={control ? "text-muted @max-[24rem]:hidden" : "text-muted"}>
            {fileSize(file.size)}
          </span>
        ) : null}
        <IconButton
          className="row-action"
          label="Copy path"
          icon={<Copy />}
          onClick={() => void copy()}
        />
        {!pdf && contents.button}
        {actions.button}
        {actions.controls}
      </div>
      <div role="status" className="px-2">
        {file.linkedItem && file.version !== undefined && file.size === 0 && (
          <p>This file is empty.</p>
        )}
        {file.loading && file.rest !== "loading" ? (
          <Clock aria-label="Loading" className="size-3.5 text-muted" />
        ) : null}
        {file.failure && !hasBar ? (
          <div>
            {failureText(file.failure)} <Button onClick={() => store.retry()}>Try again</Button>
            <UpdateAfter failure={file.failure} updated={() => store.retry()} />
          </div>
        ) : file.changed && !isOldPage ? (
          <div>
            This file changed on disk. <Button onClick={() => store.reload()}>Reload</Button>
          </div>
        ) : null}
        {contents.words}
        {file.beyond ? <p>This line is beyond what can be shown here.</p> : null}
        {file.awaited !== undefined ? (
          <p>Line {file.awaited.toLocaleString("en-GB")} is not loaded yet.</p>
        ) : null}
      </div>
      {pdf ? (
        file.changed ? null : (
          <Pdf
            source={{ session, path: file.path }}
            name={file.path.split("/").at(-1)!}
            version={file.version}
            reload={() => store.reload()}
            connection={pdf}
          />
        )
      ) : !file.linkedItem && file.version !== undefined && mediaTypeFor(file.path) ? (
        <div className="min-h-0 overflow-auto p-2">
          <MediaFile
            session={session}
            path={file.path}
            name={file.path.split("/").at(-1)!}
            version={file.version}
            otherwise={content}
          />
        </div>
      ) : (
        content
      )}
    </section>
  );
}
