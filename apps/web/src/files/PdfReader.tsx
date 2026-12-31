import { ChevronDown, ChevronUp, Download, Minus, Plus } from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type MediaSource, useConnection, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { DialogCloseButton, DialogFrame, DialogTitle } from "../ui/Dialog";
import { giveFile } from "../ui/give-file";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { fileSize } from "./document";
import { Highlight, type Occurrence, PdfFind } from "./PdfFind";
import {
  openPdf,
  type PasswordRequest,
  pdfBytes,
  type PdfBytes,
  PdfChanged,
  pdfConnection,
} from "./pdf";
import { readingArea } from "./reading-area";

interface Props {
  source: MediaSource;
  connection: string;
  name: string;
  version?: string;
  reload?: () => void;
}

export function PdfAttachment({
  id,
  name,
  size,
  children,
}: {
  id: string;
  name: string;
  size: number;
  children: ReactNode;
}) {
  const connection = pdfConnection(useConnection());
  const [opened, setOpened] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  if (!connection) return children;
  return (
    <>
      <button
        type="button"
        ref={opener}
        className="max-w-full cursor-pointer rounded-row hover:underline"
        aria-label={"Open " + name}
        onClick={() => setOpened(connection)}
      >
        {children}
      </button>
      {opened === connection && (
        <DialogFrame
          open
          onOpenChange={(open) => {
            if (!open) setOpened(undefined);
          }}
          finalFocus={opener}
          ref={dialog}
          initialFocus={() =>
            dialog.current?.querySelector<HTMLElement>("[data-reading-area]") ?? false
          }
          className="top-1/2 left-1/2 h-[850px] max-h-[calc(100dvh-32px)] w-[1020px] max-w-[calc(100vw-32px)] -translate-1/2 gap-2 overflow-hidden p-4"
        >
          <div className="flex items-center gap-2">
            <DialogTitle className="min-w-0 flex-1 truncate text-title">
              <Revealed text={name} />
            </DialogTitle>
            <span className="text-small text-muted">{fileSize(size)}</span>
            <DialogCloseButton />
          </div>
          <section className="flex min-h-0 flex-1 flex-col text-small">
            <Pdf source={{ attachment: id }} name={name} connection={connection} />
          </section>
        </DialogFrame>
      )}
    </>
  );
}

export function Pdf(props: Props) {
  const [attempt, setAttempt] = useState(0);
  return (
    <Reader
      key={JSON.stringify([props.connection, props.source, props.version, attempt])}
      {...props}
      retry={() => setAttempt((value) => value + 1)}
    />
  );
}

function Unlock({ request, done }: { request: PasswordRequest; done: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.focus();
  }, [request]);
  function unlock() {
    const field = input.current!;
    request.submit(field.value);
    field.value = "";
    done();
  }
  return (
    <div className="m-auto flex w-72 max-w-full flex-col gap-3 p-3 text-center">
      <p>This PDF needs a password. It stays on this device.</p>
      {request.wrong && (
        <p role="alert" className="text-error">
          Incorrect password. Try again.
        </p>
      )}
      <Input
        type="password"
        autoComplete="off"
        aria-label="PDF password"
        ref={input}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            unlock();
          }
        }}
      />
      <Button variant="primary" onClick={unlock}>
        Unlock
      </Button>
    </div>
  );
}

type Problem = "changed" | "read" | "broken";
function Reader({
  source,
  name,
  connection,
  version,
  reload,
  retry,
}: Props & { retry: () => void }) {
  const server = useSource();
  const [file, setFile] = useState<PdfBytes>();
  const [book, setBook] = useState<PDFDocumentProxy>();
  const [problem, setProblem] = useState<Problem>();
  const [password, setPassword] = useState<PasswordRequest>();
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [first, setFirst] = useState(1);
  const [percent, setZoom] = useState<number>();
  const zoom = percent ?? 100;
  const [find, setFind] = useState(false);
  const pending = useRef<Occurrence | undefined>(undefined);
  const [hit, setHit] = useState<Occurrence>();
  const [ratios, setRatios] = useState(new Map<number, number>());
  const [size, setSize] = useState({ width: 600, height: 500 });
  const area = useRef<HTMLDivElement>(null);
  const initial = useRef(source);
  const broken = useCallback(() => setProblem((before) => before ?? "broken"), []);
  useEffect(() => {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const renderer = new AbortController();
    function fail(error: unknown) {
      if (!signal.aborted && !renderer.signal.aborted) {
        setProblem(error instanceof PdfChanged ? "changed" : "read");
        renderer.abort();
      }
    }
    async function start() {
      const data = await pdfBytes(
        async (from, part) => {
          const current = () => pdfConnection(server.getConnection()) === connection;
          if (!current()) throw new Error("Disconnected");
          const reply = await server.readMedia(from, part);
          if (!current()) throw new Error("Disconnected");
          return reply;
        },
        initial.current,
        version,
        signal,
      );
      if (signal.aborted) return;
      setFile(data);
      try {
        const document = await openPdf(data, renderer.signal, setPassword, fail);
        if (!renderer.signal.aborted) setBook(document);
      } catch {
        if (!renderer.signal.aborted) broken();
      }
    }
    void start().catch(fail);
    return () => {
      lifetime.abort();
      renderer.abort();
    };
  }, [server, connection, version, broken]);

  async function save() {
    if (!file) return;
    setSaving(true);
    setSaveFailed(false);
    try {
      giveFile(name, await file.original());
    } catch (error) {
      if (error instanceof PdfChanged) setProblem("changed");
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  }

  const count = book?.numPages ?? 0;
  const width = Math.max(1, Math.floor(((size.width - 16) * zoom) / 100));
  const positions = useMemo(() => {
    const tops = [0];
    for (let n = 1; n <= count; n++)
      tops.push(tops[n - 1]! + Math.ceil(width * (ratios.get(n) ?? ratios.get(1) ?? 1.3)) + 12);
    return tops;
  }, [count, width, ratios]);
  const measure = useCallback(
    (n: number, ratio: number) =>
      setRatios((before) => (before.get(n) === ratio ? before : new Map(before).set(n, ratio))),
    [],
  );
  const previous = useRef(positions);
  const scroll = useRef(0);
  const go = useCallback((n: number) => {
    const box = area.current!;
    box.scrollTop = previous.current[n - 1]!;
    scroll.current = box.scrollTop;
    setPage(n);
    setFirst(n);
  }, []);
  useLayoutEffect(() => {
    const box = area.current!;
    const before = previous.current;
    previous.current = positions;
    if (!count || before === positions) return;
    const from = before[page - 1] ?? 0;
    const fraction = (scroll.current - from) / ((before[page] ?? 1) - from);
    box.scrollTop = positions[page - 1]! + fraction * (positions[page]! - positions[page - 1]!);
    scroll.current = box.scrollTop;
  }, [positions, page, count]);
  useLayoutEffect(() => {
    const box = area.current!;
    const resize = () =>
      setSize({ width: box.clientWidth || 600, height: box.clientHeight || 500 });
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const show = useCallback(
    (match?: Occurrence) => {
      pending.current = match;
      setHit(match);
      if (match) go(match.page);
    },
    [go],
  );
  const closeFind = useCallback(() => {
    setFind(false);
    pending.current = undefined;
    setHit(undefined);
    area.current?.focus();
  }, []);
  useEffect(() => {
    if (!book || problem) return;
    const root = area.current!.closest("section")!;
    function key(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() === "f" &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        setFind(true);
        const field = root.querySelector<HTMLInputElement>('[aria-label="Find in PDF"]');
        field?.focus();
        field?.select();
      } else if (find && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeFind();
      }
    }
    root.addEventListener("keydown", key, true);
    return () => root.removeEventListener("keydown", key, true);
  }, [book, problem, find, closeFind]);
  const visible: number[] = [];
  for (
    let n = Math.max(first - 1, 1);
    n <= count && (n <= first + 1 || positions[n - 2]! < positions[first]! + size.height);
    n++
  )
    visible.push(n);
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 py-1 tabular-nums">
        <span className="mr-auto px-1" aria-live="polite">
          {count ? `${page} / ${count}` : null}
        </span>
        <IconButton
          label="Previous page"
          icon={<ChevronUp />}
          disabled={!!problem || page === 1}
          onClick={() => go(page - 1)}
        />
        <IconButton
          label="Next page"
          icon={<ChevronDown />}
          disabled={!!problem || page >= count}
          onClick={() => go(page + 1)}
        />
        <IconButton
          label="Zoom out"
          icon={<Minus />}
          disabled={!!problem || !book || zoom <= 25}
          onClick={() => setZoom(zoom - 25)}
        />
        <Button
          variant="quiet"
          size="small"
          aria-label="Fit to width"
          disabled={!book || !!problem}
          onClick={() => setZoom(undefined)}
        >
          {percent === undefined ? "Fit" : zoom + "%"}
        </Button>
        <IconButton
          label="Zoom in"
          icon={<Plus />}
          disabled={!!problem || !book || zoom >= 400}
          onClick={() => setZoom(zoom + 25)}
        />
        <IconButton
          label={"Save " + name}
          icon={<Download />}
          disabled={!file || saving || problem === "changed"}
          onClick={() => void save()}
        />
      </div>
      {saveFailed && (
        <p role="alert" className="text-error">
          Could not save the file.
        </p>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {find && book && !problem && (
          <PdfFind book={book} show={show} close={closeFind} broken={broken} />
        )}
        <div
          ref={area}
          {...readingArea(name)}
          data-reading-area=""
          className="flex min-h-0 flex-1 flex-col overflow-auto overscroll-contain rounded-row bg-fill [overflow-anchor:none]"
          onScroll={({ currentTarget: box }) => {
            if (!count) return;
            scroll.current = box.scrollTop;
            const bottom =
              box.clientHeight > 0 &&
              box.scrollHeight > box.clientHeight &&
              box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
            const index = positions.findLastIndex((top) => top <= box.scrollTop + 1);
            const start = Math.min(count, Math.max(1, index + 1));
            setFirst(start);
            setPage(bottom ? count : start);
          }}
        >
          {problem ? (
            <div className="m-auto p-3 text-center" role="alert">
              {problem === "changed"
                ? "This file changed."
                : problem === "read"
                  ? "Could not read the PDF."
                  : "This PDF is damaged or uses an unsupported format."}{" "}
              <Button onClick={problem === "changed" ? (reload ?? retry) : retry}>
                {problem === "changed" ? "Reload" : "Try again"}
              </Button>
            </div>
          ) : password ? (
            <Unlock
              request={password}
              done={() => {
                setPassword(undefined);
                area.current?.focus();
              }}
            />
          ) : book ? (
            <div className="relative mx-auto shrink-0" style={{ width, height: positions[count] }}>
              {visible.map((n) => (
                <Sheet
                  key={n}
                  book={book}
                  page={n}
                  top={positions[n - 1]!}
                  width={width}
                  measure={measure}
                  broken={broken}
                  pending={pending}
                  hit={hit?.page === n ? hit : undefined}
                />
              ))}
            </div>
          ) : (
            <span className="m-auto" role="status">
              Loading PDF…
            </span>
          )}
        </div>
      </div>
    </>
  );
}

function Sheet({
  book,
  page,
  top,
  width,
  measure,
  broken,
  hit,
  pending,
}: {
  book: PDFDocumentProxy;
  page: number;
  top: number;
  width: number;
  measure: (n: number, ratio: number) => void;
  broken: () => void;
  hit?: Occurrence;
  pending: RefObject<Occurrence | undefined>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [natural, setNatural] = useState(0);
  useEffect(() => {
    let closed = false;
    let task: RenderTask | undefined;
    let sheet: PDFPageProxy | undefined;
    const image = canvas.current!;
    async function draw() {
      sheet = await book.getPage(page);
      if (closed) return;
      const size = sheet.getViewport({ scale: 1 });
      measure(page, size.height / size.width);
      const scale = Math.min(
        (width * (window.devicePixelRatio || 1)) / size.width,
        Math.sqrt(8000000 / (size.width * size.height)),
      );
      const viewport = sheet.getViewport({ scale });
      image.width = Math.ceil(viewport.width);
      image.height = Math.ceil(viewport.height);
      task = sheet.render({ canvas: image, viewport, annotationMode: 0 });
      await task.promise;
      if (!closed) setNatural(size.width);
    }
    void draw().catch(() => {
      if (!closed) broken();
    });
    return () => {
      closed = true;
      task?.cancel();
      image.width = image.height = 0;
      sheet?.cleanup();
    };
  }, [book, page, width, measure, broken]);
  return (
    <div className="absolute w-full overflow-hidden bg-sheet" style={{ top }}>
      <canvas aria-label={"Page " + page} className="block w-full" ref={canvas} />
      {!natural && (
        <span
          role="status"
          className="absolute inset-0 m-auto h-fit w-fit rounded-row bg-sheet px-2 py-1 text-muted"
        >
          Loading…
        </span>
      )}
      {hit && natural > 0 && <Highlight pending={pending} hit={hit} scale={width / natural} />}
    </div>
  );
}
