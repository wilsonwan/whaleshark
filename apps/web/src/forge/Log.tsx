import { overlayOpen } from "../shell/overlays";
import { moveDialogOpen } from "../worktrees/move-command";
import { failed } from "../sessions";
import { useEffectEvent, useReducer, useLayoutEffect, useRef, useState } from "react";
import { plainText } from "../git/paths";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { ScrollArea } from "../ui/ScrollArea";
import { date } from "./Rows";
import { useForge, useRead } from "./reads";
import type { Reply } from "./source";
import { extendLog, type LogPage } from "./log-range";

const height = 24;
const visible = 16;
export function Log({ job, name, revision }: { job: string; name: string; revision: number }) {
  const { current } = useForge();
  const read = useRead();
  const search = useRead();
  const windowPage = useRef<LogPage>(undefined);
  const [, redraw] = useReducer((n) => n + 1, 0);
  const page = windowPage.current;
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Reply<"logSearch">>();
  const [selected, setSelected] = useState<number>();
  const [top, setTop] = useState(0);
  const [copyError, setCopyError] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const [position, move] = useState<{ top: number; hit?: number }>();
  const jumping = useRef(false);
  const lines = page?.lines ?? [];
  const first = lines[0]?.line;
  const last = lines.at(-1)?.line;
  const valid = query.length > 0 && !query.includes("\0") && Array.from(query).length <= 200;
  function display(value: LogPage, at: number, hit?: number) {
    windowPage.current = { ...value, lines: value.lines.slice() };
    setCopyError(false);
    const next = Math.min(Math.max(0, value.lines.length - visible), Math.max(0, at));
    if (hit !== undefined && viewport.current?.contains(document.activeElement))
      viewport.current.focus({ preventScroll: true });
    setTop(next);
    move({ top: next, hit });
    setSelected(hit);
  }
  const isCurrent = useEffectEvent(current);
  useLayoutEffect(() => {
    if (!viewport.current || !position) return;
    const element = viewport.current;
    element.scrollTop = position.top * height;
    if (
      position.hit !== undefined &&
      isCurrent() &&
      document.activeElement?.closest("[data-forge-log]")
    )
      element
        .querySelector<HTMLElement>(`[data-log-line="${position.hit}"]`)
        ?.focus({ preventScroll: true });
  }, [position]);
  function tail(refresh: boolean) {
    search.cancel();
    jumping.current = false;
    read.read(
      (forge) => forge.log({ job, from: -200, count: 200, ...(refresh && { refresh: true }) }),
      (value) => {
        setResult(undefined);
        display(value, value.lines.length - visible);
      },
    );
  }
  const loadTail = useEffectEvent(tail);
  useLayoutEffect(() => {
    loadTail(revision > 1);
  }, [revision]);
  function extend(earlier: boolean) {
    if (!page || read.pending() || search.pending()) return;
    search.cancel();
    jumping.current = false;
    read.read(
      (forge, active) => extendLog(forge, job, page, earlier, active, redraw),
      (value) => {
        const anchor = earlier ? first! : last! + 1;
        display(value, anchor - value.lines[0]!.line - (earlier ? visible : 0));
      },
    );
  }
  function jump(line: number) {
    if (read.pending() && !jumping.current) return;
    read.cancel();
    jumping.current = false;
    if (page && first !== undefined && last !== undefined && line >= first && line <= last) {
      display(page, line - first, line);
    } else {
      jumping.current = true;
      read.read(
        async (forge) => {
          const reply = await forge.log({ job, from: line, count: 200 });
          return reply.ok && reply.value.lines[0]?.line !== line
            ? failed<LogPage>("This match is no longer available.")
            : reply;
        },
        (value) => {
          jumping.current = false;
          display(value, 0, line);
        },
      );
    }
  }
  function find(backwards: boolean) {
    if (!valid || search.pending() || read.pending()) return;
    if (result) {
      const { matches } = result;
      if (matches.length) {
        const index = selected === undefined ? (backwards ? 0 : -1) : matches.indexOf(selected);
        jump(matches[(index + (backwards ? -1 : 1) + matches.length) % matches.length]!);
      }
      return;
    }
    search.read(
      (forge) => forge.logSearch({ job, text: query }),
      (value) => {
        setResult(value);
        const hit = backwards ? value.matches.at(-1) : value.matches[0];
        if (hit !== undefined) jump(hit);
      },
    );
  }
  const start = Math.max(0, top - visible);
  async function copyLines() {
    try {
      await navigator.clipboard.writeText(lines.map((l) => l.text).join("\n"));
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }
  return (
    <section
      data-forge-log=""
      aria-label={"Log of " + plainText(name)}
      className="flex min-w-0 flex-col gap-2"
      onKeyDown={(e) => {
        if (
          !e.defaultPrevented &&
          e.key === "Enter" &&
          !e.repeat &&
          !e.nativeEvent.isComposing &&
          !overlayOpen() &&
          !moveDialogOpen() &&
          !document.querySelector('[role="dialog"]:not([data-ending-style])') &&
          (e.target instanceof HTMLInputElement ||
            (e.target instanceof HTMLElement && e.target.hasAttribute("data-log-line")))
        ) {
          e.preventDefault();
          find(e.shiftKey);
        }
      }}
    >
      <h3 className="sr-only">
        Log of <Revealed controls text={name} />
      </h3>
      <div className="flex flex-wrap items-center gap-1">
        {page && lines.length > 0 && (
          <p className="mr-auto text-small text-muted">
            Lines {first}–{last} of {page.total}
          </p>
        )}
        {page && first !== undefined && first > 1 && (
          <Button
            size="small"
            variant="quiet"
            disabled={read.busy || search.busy}
            onClick={() => extend(true)}
          >
            Load earlier
          </Button>
        )}
        {page && last !== undefined && last < page.total && (
          <Button
            size="small"
            variant="quiet"
            disabled={read.busy || search.busy}
            onClick={() => extend(false)}
          >
            Load later
          </Button>
        )}
        {page && lines.length > 0 && (
          <Button size="small" variant="quiet" onClick={() => void copyLines()}>
            Copy lines
          </Button>
        )}
        <Button
          size="small"
          variant="quiet"
          onClick={() => {
            if (!read.pending()) tail(true);
          }}
        >
          Refresh log
        </Button>
      </div>
      {copyError && <p role="alert">Could not copy the lines.</p>}
      {read.status}
      {page && page.dropped > 0 && <p>{page.dropped} earlier lines were lost.</p>}
      {page && !lines.length && <p>The log is empty.</p>}
      <div className="flex items-center gap-2">
        <Input
          aria-label="Search the log"
          placeholder="Search the log"
          value={query}
          onChange={(e) => {
            search.cancel();
            if (jumping.current) read.cancel();
            jumping.current = false;
            setQuery(e.target.value);
            setResult(undefined);
            setSelected(undefined);
          }}
        />
        <Button
          className="shrink-0"
          disabled={!valid || read.busy || search.busy}
          onClick={() => find(false)}
        >
          Find next
        </Button>
      </div>
      {query && !valid && <p>Enter 1 to 200 characters.</p>}
      {search.status}
      <div role="status">
        {result && (
          <>
            {result.matches.length} {result.matches.length === 1 ? "match" : "matches"}
            {result.more && " · More matches: narrow the search"}
          </>
        )}
      </div>
      {result && (
        <ScrollArea className="max-h-24">
          {result.matches.map((line) => (
            <Button key={line} onClick={() => jump(line)}>
              Line {line}
            </Button>
          ))}
        </ScrollArea>
      )}
      <div
        ref={viewport}
        tabIndex={0}
        className="overflow-auto rounded-row bg-fill px-3 font-code text-code"
        style={{ maxHeight: height * visible }}
        onScroll={(e) => setTop(Math.floor(e.currentTarget.scrollTop / height))}
      >
        <div style={{ height: lines.length * height, paddingTop: start * height }}>
          {lines.slice(start, top + 2 * visible).map((l) => (
            <div
              key={l.line}
              data-log-line={l.line}
              tabIndex={-1}
              style={{ height }}
              className="w-max min-w-full whitespace-pre focus:bg-chosen"
            >
              {l.line} {l.time !== null && date(l.time) + " "}
              <Revealed controls text={l.text} />
              {l.cut && " [cut]"}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
