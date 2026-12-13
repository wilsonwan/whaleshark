import { forgeFilePathSchema } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { plainText } from "../git/paths";
import {
  Fragment,
  type ReactNode,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  highlight,
  highlightedNow,
  type CodeToken,
  type HighlightedCode,
} from "../markdown/highlight";
import { cx } from "../ui/classes";
import { useKeepInPlace, useScrollRoot } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { languageForPath } from "./language";
import { diffLength, hunkHeader, type DiffLineKind, type Hunk } from "./model";
import { count } from "../ui/count";

/*
  A diff, as hunks of numbered lines. Edit cards in the timeline use it, and so will the
  approvals panel. It shows its first lines, and the rest up to a limit on request. Lines are
  highlighted for the file's language only once they are on screen or about to be.
*/

/** The lines an open diff shows at first. */
export const initialLines = 20;
/** The most lines a diff shows. */
export const diffLineLimit = 2000;
/** Lines per part that is highlighted on its own. */
const blockSize = 20;
/** How far outside the view a part starts to be highlighted. */
const ahead = "400px";

export interface LineSelection {
  path: string;
  side: "old" | "new";
  line: number;
  startLine?: number;
}

type SelectLine = (
  hunk: number,
  side: LineSelection["side"],
  line: number,
  extend: boolean,
) => void;

function lineButton(select: SelectLine, hunk: number, side: LineSelection["side"], line?: number) {
  if (line === undefined || !Number.isInteger(line) || line < 1 || line > 2147483647) return null;
  return (
    <Button
      aria-label={`Select ${side} line ${line}`}
      className="px-1 py-0"
      onClick={(event) => {
        if (event.detail <= 1) select(hunk, side, line, event.shiftKey);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (!event.repeat && !event.nativeEvent.isComposing)
          select(hunk, side, line, event.shiftKey);
      }}
    >
      {side} {line}
    </Button>
  );
}

type Annotations = (oldLine: number | undefined, newLine: number | undefined) => ReactNode;
interface Row {
  oldLine?: number;
  newLine?: number;
  kind: DiffLineKind;
  text: string;
  /** The new line number for context and added lines, the old one for removed lines. */
  number: number;
}

interface Block {
  hunkIndex: number;
  key: string;
  /** The hunk's header, on the first block of each hunk. */
  header: string | null;
  rows: Row[];
}

/** The rows of the first `limit` lines, in blocks, and the widest line number among them. */
export function diffBlocks(hunks: readonly Hunk[], limit: number) {
  const blocks: Block[] = [];
  let shown = 0;
  let widest = 0;
  for (const [hunkIndex, hunk] of hunks.entries()) {
    if (shown >= limit) break;
    let old = hunk.oldStart;
    let next = hunk.newStart;
    const rows: Row[] = [];
    for (const line of hunk.lines) {
      if (shown >= limit) break;
      const oldLine = line.kind === "added" ? undefined : old++;
      const newLine = line.kind === "removed" ? undefined : next++;
      const number = newLine ?? oldLine!;
      widest = Math.max(widest, number);
      rows.push({ ...line, number, oldLine, newLine });
      shown++;
    }
    for (let start = 0; start < rows.length; start += blockSize) {
      blocks.push({
        hunkIndex,
        key: `${hunkIndex}:${start}`,
        header: start === 0 ? hunkHeader(hunk) : null,
        rows: rows.slice(start, start + blockSize),
      });
    }
  }
  return { blocks, widest };
}

/** Whether an element is on screen or about to be. Once it has been, it stays so. */
function useSeen<T extends Element>() {
  const root = useScrollRoot();
  const element = useRef<T>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const target = element.current;
    if (seen || !target) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { root, rootMargin: `${ahead} 0px` },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [root, seen]);
  return { element, seen };
}

interface Highlighted {
  key: string;
  next: HighlightedCode | null;
  old: HighlightedCode | null;
}

/**
  The tokens of each row, or null until highlighted or for a language the highlighter does not
  know. The new side, context and added lines, is highlighted as one text, and the old side,
  context and removed lines, as another. So each side reads as code would.
*/
function useRowTokens(lang: string | null, rows: Row[], seen: boolean) {
  const sides = useMemo(() => {
    const next: string[] = [];
    const old: string[] = [];
    for (const row of rows) {
      if (row.kind !== "removed") next.push(row.text);
      if (row.kind !== "added") old.push(row.text);
    }
    return {
      next: next.join("\n"),
      old: rows.some((row) => row.kind === "removed") ? old.join("\n") : null,
    };
  }, [rows]);
  const wanted = lang !== null && seen;
  const key = `${lang}\u0000${sides.next}\u0000${sides.old}`;
  const [result, setResult] = useState<Highlighted | null>(() => {
    if (!wanted) return null;
    const next = highlightedNow(lang, sides.next);
    const old = sides.old === null ? null : highlightedNow(lang, sides.old);
    return next === undefined || old === undefined ? null : { key, next, old };
  });
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void Promise.all([
      highlight(lang, sides.next),
      sides.old === null ? null : highlight(lang, sides.old),
    ]).then(([next, old]) => {
      if (live) setResult({ key, next, old });
    });
    return () => {
      live = false;
    };
  }, [wanted, lang, sides, key]);
  if (!wanted || result?.key !== key || !result.next) return null;
  const tokens: Array<CodeToken[] | undefined> = [];
  let newIndex = 0;
  let oldIndex = 0;
  for (const row of rows) {
    if (row.kind === "removed") tokens.push(result.old?.[oldIndex]);
    else tokens.push(result.next[newIndex]);
    if (row.kind !== "removed") newIndex++;
    if (row.kind !== "added") oldIndex++;
  }
  return tokens;
}

const rowBackground: Record<DiffLineKind, string> = {
  context: "bg-elevated",
  added: "bg-diff-add",
  removed: "bg-diff-del",
};

const signs: Record<DiffLineKind, { sign: string; className: string }> = {
  context: { sign: " ", className: "" },
  added: { sign: "+", className: "text-diff-add-fg" },
  removed: { sign: "−", className: "text-diff-del-fg" },
};

/** Gutter widths by the digits of the widest line number. */
const gutterWidths = ["w-[3ch]", "w-[3ch]", "w-[3ch]", "w-[3ch]", "w-[4ch]", "w-[5ch]", "w-[6ch]"];
const gutterWidth = (widest: number) => gutterWidths[String(widest).length] ?? "w-[7ch]";

/**
  A row's tokens, only when they join back to exactly the row's text. Otherwise, such as when
  a row's text held a line break, the row is drawn plain, so no row shows another's text.
*/
function drawnTokens(tokens: CodeToken[] | undefined, text: string): CodeToken[] | undefined {
  if (!tokens) return undefined;
  let joined = "";
  for (const token of tokens) joined += token.content;
  return joined === text ? tokens : undefined;
}

function Tokens({ tokens }: { tokens: CodeToken[] }) {
  return tokens.map((token, index) =>
    token.className ? (
      <span key={index} className={token.className}>
        <Revealed text={token.content} />
      </span>
    ) : (
      <Revealed key={index} text={token.content} />
    ),
  );
}

const DiffBlock = memo(function DiffBlock({
  block,
  lang,
  gutter,
  select,
  annotations,
}: {
  annotations?: Annotations;
  select?: SelectLine;
  block: Block;
  lang: string | null;
  gutter: string;
}) {
  const { element, seen } = useSeen<HTMLDivElement>();
  const tokens = useRowTokens(lang, block.rows, seen);
  return (
    <div ref={element} data-highlighted={tokens ? "" : undefined}>
      {block.header ? (
        <div className="bg-diff-hunk text-diff-hunk-fg">
          <span className="sticky left-0 inline-block bg-diff-hunk px-3 whitespace-pre">
            {block.header}
          </span>
        </div>
      ) : null}
      {block.rows.map((row, index) => {
        const line = drawnTokens(tokens?.[index], row.text);
        return (
          <Fragment key={index}>
            <div data-line={row.kind} className={cx("flex", rowBackground[row.kind])}>
              <span
                className={cx("sticky left-0 flex shrink-0 select-none", rowBackground[row.kind])}
              >
                {select ? (
                  <>
                    {lineButton(select, block.hunkIndex, "old", row.oldLine)}
                    {lineButton(select, block.hunkIndex, "new", row.newLine)}
                  </>
                ) : (
                  <span className={cx("box-content pr-2 pl-3 text-right text-subtle", gutter)}>
                    {row.number}
                  </span>
                )}
                <span aria-hidden className={cx("w-[2ch] shrink-0", signs[row.kind].className)}>
                  {signs[row.kind].sign}
                </span>
              </span>
              {row.kind === "context" ? null : (
                <span className="sr-only select-none">{row.kind} </span>
              )}
              <span className="pr-3 whitespace-pre">
                {line ? <Tokens tokens={line} /> : <Revealed text={row.text} />}
              </span>
            </div>
            {annotations?.(row.oldLine, row.newLine)}
          </Fragment>
        );
      })}
    </div>
  );
});

const lines = (value: number) => (value === 1 ? "line" : "lines");

/** A file's diff. */
export const DiffView = memo(function DiffView({
  path,
  hunks,
  linesOmitted = 0,
  full = false,
  onSelectLine,
  annotations,
}: {
  annotations?: Annotations;
  onSelectLine?: (selection: LineSelection) => void;
  /** The file's path, which gives its language. */
  path: string;
  hunks: readonly Hunk[];
  linesOmitted?: number;
  /** Shows every line up to the limit from the start, with no "Show more". */
  full?: boolean;
}) {
  const anchor = useRef<{ hunk: number; side: LineSelection["side"]; line: number }>(undefined);
  const selectable = !!onSelectLine && forgeFilePathSchema.safeParse(path).success;
  useLayoutEffect(() => {
    anchor.current = undefined;
  }, [path, hunks, selectable]);
  const select: SelectLine = (hunk, side, line, extend) => {
    if (!extend) {
      anchor.current = { hunk, side, line };
      onSelectLine?.({ path, side, line });
      return;
    }
    const start = anchor.current;
    if (!start || start.hunk !== hunk || start.side !== side || start.line === line) return;
    onSelectLine?.({
      path,
      side,
      startLine: Math.min(start.line, line),
      line: Math.max(start.line, line),
    });
  };
  const keepInPlace = useKeepInPlace();
  const [expanded, setExpanded] = useState(full);
  const scroller = useRef<HTMLDivElement>(null);
  const showMore = () => {
    keepInPlace(() => setExpanded(true));
    // The button goes, so focus stays in the diff, without scrolling it into view.
    scroller.current?.focus({ preventScroll: true });
  };
  const total = useMemo(() => diffLength(hunks), [hunks]);
  const limit = expanded ? diffLineLimit : initialLines;
  const { blocks, widest } = useMemo(() => diffBlocks(hunks, limit), [hunks, limit]);
  const lang = useMemo(() => languageForPath(path), [path]);
  const gutter = gutterWidth(widest);
  const more = Math.min(total, diffLineLimit) - initialLines;
  const hidden = Math.max(0, total - diffLineLimit) + linesOmitted;

  return (
    <div className="min-w-0">
      <div
        ref={scroller}
        role="region"
        aria-label={`Diff of ${plainText(path)}`}
        tabIndex={0}
        className="overflow-x-auto font-code text-code text-primary outline-offset-[-2px]"
      >
        <div className="w-max min-w-full">
          {blocks.map((block) => (
            <DiffBlock
              key={block.key}
              block={block}
              lang={lang}
              gutter={gutter}
              select={selectable ? select : undefined}
              annotations={annotations}
            />
          ))}
        </div>
      </div>
      {!expanded && more > 0 ? (
        <button
          type="button"
          onClick={showMore}
          className="flex h-7 w-full items-center border-t border-line px-3 text-small text-accent hover:bg-hover"
        >
          Show {count(more)} more {lines(more)}
        </button>
      ) : null}
      {(expanded || more <= 0) && hidden > 0 ? (
        <p className="border-t border-line px-3 py-1 text-small text-muted">
          {count(hidden)} {lines(hidden)} not shown
        </p>
      ) : null}
    </div>
  );
});
