import { Clock } from "lucide-react";
import { Copy } from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { languageForPath } from "../diff";
import { hiddenDiffText } from "../git/model";
import { plainText } from "../git/paths";
import { PathText } from "../git/PathText";
import { highlight, highlightedNow, Markdown, parseMarkdownFile } from "../markdown";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { fileSize, lineHeight, type OpenFile } from "./document";
import { FileText } from "./FileText";
import type { FilesStore } from "./store";
import { UpdateAfter } from "../connection";

function Lines({ file, store }: { file: OpenFile; store: FilesStore }) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(400);
  const [, redraw] = useState(0);
  const first = Math.max(0, Math.floor(file.scroll / lineHeight) - 10);
  const end = Math.min(file.lines, Math.ceil((file.scroll + height) / lineHeight) + 10);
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
    box.scrollTop = file.scroll;
    box.scrollLeft = file.left;
    if (end >= file.lines) store.more();
  }, [file, file.scroll, file.left, file.lines, end, store, file.loading]);
  return (
    <div
      ref={ref}
      className="min-h-0 flex-1 overflow-auto overscroll-contain"
      onScroll={(event) => {
        const box = event.currentTarget;
        file.scroll = box.scrollTop;
        file.left = box.scrollLeft;
        if (file.scroll || file.left) file.showSource = true;
        redraw((n) => n + 1);
      }}
    >
      <code
        className="block w-max min-w-full font-code text-code whitespace-pre select-text"
        style={{
          height: file.lines * lineHeight,
          paddingTop: first * lineHeight,
          lineHeight: lineHeight + "px",
        }}
        data-highlighted={tokens ? "" : undefined}
      >
        {lines.map((line, index) => {
          const number = first + index + 1;
          const hit = file.match(number);
          const colour = tokens?.[index];
          return (
            <div
              key={number}
              data-line={number}
              aria-current={file.marked === number ? "location" : undefined}
              className="pr-4 aria-[current=location]:bg-accent-soft"
              style={{ height: lineHeight }}
            >
              <span
                aria-hidden
                data-number={number}
                className="sticky left-0 mr-3 inline-block min-w-14 bg-fill pr-2 text-right text-subtle select-none before:content-[attr(data-number)]"
              />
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

export interface FilePictureProps {
  session: string;
  path: string;
  version: string;
  /** Stands in its place when it cannot be shown. */
  otherwise: ReactNode;
}

const isPictureName = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path);

export function Viewer({
  file,
  store,
  session,
  Picture,
}: {
  file: OpenFile;
  store: FilesStore;
  session: string;
  Picture: ComponentType<FilePictureProps>;
}) {
  const markdown = file.markdown;
  const preview = useMemo(() => (markdown ? parseMarkdownFile(markdown) : null), [markdown]);
  const { showSource } = file;
  const [copyFailed, setCopyFailed] = useState(false);
  const hidden = file.kind === "text" ? null : <p className="px-2">{hiddenDiffText[file.kind]}</p>;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(file.path);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  };
  return (
    <section
      aria-label={plainText(file.path)}
      data-file-viewer=""
      tabIndex={0}
      className="flex min-h-0 flex-[2] flex-col  text-small"
    >
      <div className="action-row flex items-center gap-2 rounded-card bg-fill px-2 py-1">
        <strong title={plainText(file.path)} className="min-w-0 flex-1 truncate">
          <PathText text={file.path} />
        </strong>
        {copyFailed ? "Could not copy path" : null}
        {file.crlf ? "CRLF" : null}
        {file.version !== undefined ? (
          <span className="text-muted">{fileSize(file.size)}</span>
        ) : null}
        {preview ? (
          <Button variant="quiet" size="small" onClick={() => store.toggleSource()}>
            {showSource ? "Preview" : "Source"}
          </Button>
        ) : null}
        <IconButton
          className="row-action"
          label="Copy path"
          icon={<Copy />}
          onClick={() => void copy()}
        />
      </div>
      <div role="status" className="px-2">
        {file.loading ? <Clock aria-label="Loading" className="size-3.5 text-muted" /> : null}
        {file.failure ? (
          <div>
            {file.failure.code === "not_found"
              ? "This file no longer exists."
              : plainText(file.failure.message)}{" "}
            <Button onClick={() => store.retry()}>Try again</Button>
            <UpdateAfter failure={file.failure} updated={() => store.retry()} />
          </div>
        ) : file.changed ? (
          <div>
            This file changed on disk. <Button onClick={() => store.reload()}>Reload</Button>
          </div>
        ) : null}
        {file.beyond ? <p>This line is beyond what can be shown here.</p> : null}
      </div>
      {file.kind !== "text" ? (
        file.kind === "binary" && file.version !== undefined && isPictureName(file.path) ? (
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
      ) : file.version !== undefined ? (
        <>
          {file.large && (!preview || showSource) ? (
            <p className="px-2 text-muted">Too large to highlight</p>
          ) : null}
          {preview && !showSource ? (
            <div
              key={file.path}
              className="min-h-0 flex-1 overflow-auto overscroll-contain p-2 select-text"
            >
              <Markdown text={preview} />
            </div>
          ) : (
            <Lines file={file} store={store} />
          )}
          {file.truncated ? (
            <p className="p-2">The rest of this file is not shown ({fileSize(file.size)})</p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
