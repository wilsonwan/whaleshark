import { checkName } from "./reader";
import { useWaitingSteps } from "./waiting";
import { workingSince } from "./work";
import { StepIcon, stepPanel, stepRow } from "./Step";
import { Elapsed } from "./Jobs";
import { Check, CircleMinus, Clock, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cx } from "../ui/classes";
import { DisclosureButton, useDisclosure } from "./Disclosure";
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
      className="my-1 max-h-[320px] overflow-auto rounded-card bg-fill outline-offset-[-2px]"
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

function LineEnd({ call, failed }: { call: LineCall; failed: boolean }) {
  const parts = toolLineEnd(call);
  if (failed && !parts.some((part) => part.kind === "exit"))
    parts.unshift({ kind: "exit", text: "Failed" });
  if (parts.length === 0) return null;
  return (
    <span data-end className="flex shrink-0 items-center gap-2 text-muted">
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
export function ToolLine({
  call,
  full = false,
  quiet = false,
}: {
  call: LineCall;
  /** Whether it starts open. */
  full?: boolean;
  /** Whether it starts closed also when it failed. */
  quiet?: boolean;
}) {
  const [startsOpen] = useState(full);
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
  const { open, trigger, panel } = useDisclosure(startsOpen || (failed && !quiet));
  const waits = useWaitingSteps().has(call.id);
  const state = waits ? "waiting" : status;
  const name = toolLineName(call, state);
  const subject = toolSubject(tool);

  const verb = toolVerb(tool, state);

  const row = (
    <>
      <StepIcon kind={tool.kind} status={failed ? "failed" : status} />
      <span
        className={cx(
          "max-w-[35%] truncate",
          tool.kind !== "other" && !waits && !endedWords[status] && "sr-only",
        )}
      >
        <Revealed text={verb} />
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span data-subject className="min-w-0 truncate">
          {subject.map((part, index) =>
            part.code ? (
              <span key={index} className="font-code text-meta">
                <Revealed text={part.text} />
              </span>
            ) : (
              <span key={index} className="text-muted">
                {part.text}
              </span>
            ),
          )}
        </span>
        {check && (passed || failed) ? (
          <span data-result className={cx("shrink-0", failed ? "text-error" : "text-muted")}>
            {result ?? (failed ? "Failed" : "Passed")}
          </span>
        ) : null}
      </span>
      {waits ? null : status === "running" ? (
        <span className="shrink-0 text-muted">
          <Elapsed start={workingSince(call)} />
        </span>
      ) : (
        <LineEnd call={call} failed={failed && !check} />
      )}
    </>
  );

  return (
    <article className="-mx-1.5 min-w-0">
      {details ? (
        <>
          <DisclosureButton {...trigger} arrow={false} aria-label={name} className={stepRow}>
            {row}
          </DisclosureButton>
          <div {...panel} className={stepPanel}>
            {open ? <DetailsBox details={details} follow={tool.kind === "command"} /> : null}
          </div>
        </>
      ) : (
        <div className={stepRow}>
          <span className="sr-only">{name}</span>
          <span aria-hidden className="contents">
            {row}
          </span>
        </div>
      )}
    </article>
  );
}
