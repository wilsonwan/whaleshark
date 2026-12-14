import { checkName } from "./reader";
import { Elapsed } from "./Jobs";
import { Check, CircleMinus, Clock, ChevronRight, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { distanceFromEnd, nextFollowing } from "./follow";
import type { Tool, ToolCall, ToolStatus } from "./model";
import {
  endedWords,
  lastLines,
  toolDetails,
  toolLineEnd,
  toolLineName,
  toolSubject,
  toolVerb,
  type ToolDetails,
} from "./tools";

export type LineCall = ToolCall & { tool: Exclude<Tool, { kind: "edit" }> };

const icons: Record<ToolStatus, React.ReactNode> = {
  running: <Clock data-status="running" className="text-muted" />,
  done: <Check data-status="done" className="text-done" />,
  failed: <X data-status="failed" className="text-error" />,
  declined: <CircleMinus data-status="declined" className="text-muted" />,
  cancelled: <CircleMinus data-status="cancelled" className="text-muted" />,
};

export function StatusIcon({ status }: { status: ToolStatus }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[2]"
    >
      {icons[status]}
    </span>
  );
}

/** "Declined" or "Cancelled", for a call that never finished. */
export function EndedWord({ status }: { status: ToolStatus }) {
  const word = endedWords[status];
  return word ? <span className="text-muted">{word}</span> : null;
}

const awayKeys = new Set(["ArrowUp", "PageUp", "Home"]);
const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
const intentWindow = 250;

function DetailsBox({ details, follow }: { details: ToolDetails; follow: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(follow);
  const lastTop = useRef(0);
  const output = useMemo(
    () => (details.output === null ? null : lastLines(details.output)),
    [details.output],
  );

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    if (following.current) element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
  }, [output]);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    let intentUntil = 0;
    const intend = () => (intentUntil = performance.now() + intentWindow);
    const canScroll = (up: boolean) => (up ? element.scrollTop > 0 : distanceFromEnd(element) > 0);
    const onWheel = (event: WheelEvent) => {
      intend();
      if (event.deltaY < 0 && element.scrollTop > 0) following.current = false;
      if (event.deltaY !== 0 && canScroll(event.deltaY < 0)) event.stopPropagation();
    };
    const onKey = (event: KeyboardEvent) => {
      if (!scrollKeys.has(event.key)) return;
      intend();
      const up = awayKeys.has(event.key) || (event.key === " " && event.shiftKey);
      if (up && element.scrollTop > 0) following.current = false;
      if (canScroll(up)) event.stopPropagation();
    };
    const onScroll = () => {
      const top = element.scrollTop;
      if (performance.now() < intentUntil) {
        following.current = nextFollowing(following.current, {
          kind: "user-scroll",
          previousTop: lastTop.current,
          top,
          distanceFromEnd: distanceFromEnd(element),
        });
      }
      lastTop.current = top;
    };
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("keydown", onKey);
    element.addEventListener("pointerdown", intend);
    element.addEventListener("touchmove", intend, { passive: true });
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("pointerdown", intend);
      element.removeEventListener("touchmove", intend);
      element.removeEventListener("scroll", onScroll);
    };
  }, []);

  return (
    <div
      ref={box}
      tabIndex={0}
      aria-label="Details"
      role="region"
      className="mt-1 max-h-[320px] overflow-auto rounded-lg border border-line bg-surface outline-offset-[-2px]"
    >
      <div className="w-max min-w-full font-code text-code">
        {details.input !== null ? (
          <pre
            data-input
            className={cx(
              "px-3 py-2 whitespace-pre text-primary",
              output !== null && "border-b border-line",
            )}
          >
            <Revealed text={details.input} />
          </pre>
        ) : null}
        {output !== null ? (
          <div className="px-3 py-2">
            {output.hidden > 0 || details.outputCut ? (
              <p className="font-ui text-small text-muted">Earlier output not shown</p>
            ) : null}
            <pre data-output className="whitespace-pre text-primary">
              <Revealed text={output.text} />
            </pre>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function LineEnd({ call }: { call: LineCall }) {
  const parts = toolLineEnd(call);
  if (parts.length === 0) return null;
  return (
    <span data-end className="flex shrink-0 items-center gap-2 text-small text-muted">
      {parts.map((part) =>
        part.kind === "exit" ? (
          <span key={part.kind} className="text-error">
            {part.text}
          </span>
        ) : part.kind === "ended" ? (
          <EndedWord key={part.kind} status={call.status} />
        ) : (
          <span key={part.kind}>{part.text}</span>
        ),
      )}
    </span>
  );
}

/**
  A line with input or output to show is a disclosure button that opens them below it.
*/
export function ToolLine({ call, full = false }: { call: LineCall; full?: boolean }) {
  const { tool, status } = call;
  const details = useMemo(
    () =>
      toolDetails(tool) ??
      (tool.kind === "command" ? { input: tool.command, output: null, outputCut: false } : null),
    [tool],
  );
  const check = tool.kind === "command" ? checkName(tool.command) : undefined;
  const failed =
    status === "failed" ||
    (tool.kind === "command" && tool.exitCode !== null && tool.exitCode !== 0);
  const passed = tool.kind === "command" && status === "done" && tool.exitCode === 0;
  const summary =
    check === "Test"
      ? details?.output
          ?.split("\n")
          .findLast((line) => /^\s*Tests?\s*:?\s+\d+ (passed|failed)\b/i.test(line))
      : undefined;
  const result = summary?.match(failed ? /\b[1-9]\d* failed\b/i : /\b[1-9]\d* passed\b/i)?.[0];
  const [manual, setOpen] = useState<boolean>();
  const open = manual ?? (full || failed);
  const keepInPlace = useKeepInPlace();
  const id = useId();
  const name = toolLineName(call);
  const subject = toolSubject(tool);

  const row = (
    <>
      {details ? (
        <ChevronRight
          aria-hidden
          className={cx("size-3 shrink-0 text-muted", open && "rotate-90")}
        />
      ) : (
        <span className="size-3" />
      )}
      <span className="max-w-[35%] truncate text-small font-medium">
        <Revealed text={check ?? toolVerb(tool, status)} />
      </span>
      <span data-subject className="min-w-0 flex-1 truncate">
        {subject.map((part, index) =>
          part.code ? (
            <span key={index} className="font-code text-meta text-muted">
              <Revealed text={part.text} />
            </span>
          ) : (
            <span key={index} className="text-muted">
              {part.text}
            </span>
          ),
        )}
      </span>
      {status === "running" ? (
        <span className="flex items-center gap-1 text-meta text-muted">
          <StatusIcon status={status} />
          <Elapsed start={call.time} />
        </span>
      ) : check && (passed || failed) ? (
        <span
          className={cx(
            "flex items-center gap-1 text-meta font-medium",
            failed ? "text-error" : "text-diff-add-fg",
          )}
        >
          <StatusIcon status={failed ? "failed" : "done"} />
          {result ?? (failed ? "Failed" : "Passed")}
        </span>
      ) : (
        <>
          <StatusIcon status={failed ? "failed" : status} />
          <LineEnd call={call} />
        </>
      )}
    </>
  );
  const rowClass = "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-ui";

  return (
    <article className="-mx-1.5 min-w-0">
      {details ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={name}
            onClick={() => keepInPlace(() => setOpen(!open))}
            className={cx(rowClass, "text-left hover:bg-hover")}
          >
            {row}
          </button>
          <div id={id} hidden={!open} className="px-1.5">
            {open ? <DetailsBox details={details} follow={tool.kind === "command"} /> : null}
          </div>
        </>
      ) : (
        <div className={rowClass}>
          <span className="sr-only">{name}</span>
          <span aria-hidden className="contents">
            {row}
          </span>
        </div>
      )}
    </article>
  );
}
