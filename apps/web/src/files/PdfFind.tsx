import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";

interface Run {
  offset: number;
  text: string;
  x: number;
  y: number;
  angle: number;
  width: number;
  height: number;
  family: string;
  dir: string;
}

export interface Occurrence {
  page: number;
  start: number;
  end: number;
  runs: Run[];
}

async function scan(book: PDFDocumentProxy, page: number, pattern: RegExp) {
  const sheet = await book.getPage(page);
  const viewport = sheet.getViewport({ scale: 1 });
  const { items, styles } = await sheet.getTextContent();
  let line = "";
  const runs: Run[] = [];
  for (const item of items) {
    if (!("str" in item)) continue;
    const [a, b, c, d, e, f] = item.transform.map(Number);
    const [x, y] = viewport.convertToViewportPoint(e, f).map(Number);
    const font = styles[item.fontName];
    const angle = Math.atan2(b, a) - (viewport.rotation * Math.PI) / 180;
    const height = Math.hypot(c, d) * viewport.scale;
    const ascent = height * (font?.ascent ?? 0.8);
    runs.push({
      offset: line.length,
      text: item.str,
      x: x - ascent * Math.sin(angle),
      y: y - ascent * Math.cos(angle),
      angle: -angle,
      width: item.width * viewport.scale,
      height,
      family: font?.fontFamily ?? "sans-serif",
      dir: item.dir,
    });
    line += item.str + (item.hasEOL ? " " : "");
  }
  let first = 0;
  return Array.from(line.matchAll(pattern), (match) => {
    const start = match.index;
    const end = start + match[0].length;
    while (first < runs.length && runs[first]!.offset + runs[first]!.text.length <= start) first++;
    let last = first;
    while (last < runs.length && runs[last]!.offset < end) last++;
    return { page, start, end, runs: runs.slice(first, last) };
  });
}

export function Highlight({
  hit,
  scale,
  pending,
}: {
  hit: Occurrence;
  scale: number;
  pending: RefObject<Occurrence | undefined>;
}) {
  const first = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (pending.current !== hit) return;
    const mark = first.current?.querySelector("mark");
    const box = mark?.closest<HTMLElement>("[data-reading-area]");
    if (!mark || !box) return;
    pending.current = undefined;
    const bounds = box.getBoundingClientRect();
    const rect = mark.getBoundingClientRect();
    if (rect.top < bounds.top + 48 || rect.bottom > bounds.bottom)
      box.scrollTop += rect.top - bounds.top - box.clientHeight / 2;
    if (rect.left < bounds.left || rect.right > bounds.right)
      box.scrollLeft += rect.left - bounds.left - box.clientWidth / 2;
  }, [hit, pending]);
  return hit.runs.map((run, i) => {
    const { text, offset } = run;
    const left = Math.max(0, hit.start - offset);
    const right = hit.end - offset;
    return (
      <span
        key={i}
        ref={(element) => {
          if (i === 0) first.current = element;
          if (element && element.offsetWidth)
            element.style.transform = `rotate(${run.angle}rad) scaleX(${(run.width * scale) / element.offsetWidth})`;
        }}
        className="pointer-events-none absolute origin-top-left leading-none whitespace-pre text-transparent"
        style={{
          top: run.y * scale,
          left: run.x * scale,
          fontFamily: run.family,
          fontSize: run.height * scale,
        }}
        dir={run.dir}
      >
        {text.slice(0, left)}
        <mark className="bg-mark/60 text-transparent">{text.slice(left, right)}</mark>
        {text.slice(right)}
      </span>
    );
  });
}

export function PdfFind({
  book,
  show,
  close,
  broken,
}: {
  book: PDFDocumentProxy;
  show: (hit?: Occurrence) => void;
  close: () => void;
  broken: () => void;
}) {
  const [text, setText] = useState("");
  const [matches, setMatches] = useState<Occurrence[]>([]);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const total = matches.length;
  const selected = matches[at];
  useLayoutEffect(() => show(selected), [show, selected]);
  useEffect(() => {
    if (!text) return;
    let active = true;
    const pattern = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    async function search() {
      for (let page = 1; page <= book.numPages && active; page++) {
        const found = await scan(book, page, pattern);
        if (active && found.length) setMatches((before) => before.concat(found));
      }
      if (active) setBusy(false);
    }
    void search().catch(() => {
      if (active) broken();
    });
    return () => {
      active = false;
    };
  }, [book, text, broken]);
  function move(direction: number) {
    if (total) setAt((index) => (index + direction + total) % total);
  }
  return (
    <div className="floating-layer absolute top-1 right-1 z-10 flex max-w-full items-center gap-1 rounded-card p-1">
      <Input
        autoFocus
        aria-label="Find in PDF"
        className="w-40"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setBusy(!!event.target.value);
          setAt(0);
          setMatches([]);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            move(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className="shrink-0 text-muted tabular-nums" role="status">
        {busy && "Searching… "}
        {total ? at + 1 : 0}/{total}
      </span>
      <IconButton
        label="Previous match"
        icon={<ChevronUp />}
        disabled={!total}
        onClick={() => move(-1)}
      />
      <IconButton
        label="Next match"
        icon={<ChevronDown />}
        disabled={!total}
        onClick={() => move(1)}
      />
      <IconButton label="Close search" icon={<X />} onClick={close} />
    </div>
  );
}
