import { ChevronRight } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Markdown } from "../markdown/Markdown";
import type { Outcome } from "../sessions/project-actions";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import type { SubagentItem } from "./model";
import { formatDuration } from "./tools";

interface StopTarget {
  key: string;
  enabled: boolean;
  stop: (item: SubagentItem) => Promise<Outcome<void>> | undefined;
}

export const SubagentStopContext = createContext<StopTarget | null>(null);

function Stop({
  target,
  item,
  disclosure,
}: {
  target: StopTarget;
  item: SubagentItem;
  disclosure: RefObject<HTMLButtonElement | null>;
}) {
  const sent = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = pending ? "Stopping…" : "Stop";

  const button = useCallback(
    (element: HTMLButtonElement | null) => {
      if (!element) return;
      return () => {
        if (document.activeElement === element) disclosure.current?.focus();
      };
    },
    [disclosure],
  );

  function press() {
    if (sent.current) return;
    sent.current = true;
    const reply = target.stop(item);
    if (!reply) {
      sent.current = false;
      return;
    }
    setPending(true);
    setError(null);
    void reply.then((outcome) => {
      if (outcome.ok) return;
      sent.current = false;
      setPending(false);
      setError(outcome.failure.message);
    });
  }

  return (
    <>
      {target.enabled ? (
        <Button
          ref={button}
          className="mr-1.5"
          aria-label={`${label} ${item.name ?? "Subagent"}`}
          aria-busy={pending}
          disabled={pending}
          focusableWhenDisabled
          onClick={press}
        >
          {label}
        </Button>
      ) : null}
      {error !== null ? (
        <p
          role="alert"
          className="col-span-full px-1.5 text-small whitespace-pre-wrap text-error wrap-anywhere"
        >
          <Revealed text={error} controls />
        </p>
      ) : null}
    </>
  );
}

export function SubagentLine({ item }: { item: SubagentItem }) {
  const target = useContext(SubagentStopContext);
  const [open, setOpen] = useState(false);
  const keepInPlace = useKeepInPlace();
  const disclosure = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { progress } = item;
  const text = open ? "whitespace-pre-wrap wrap-anywhere" : "truncate";

  return (
    <article className="-mx-1.5 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-y-1">
      <button
        ref={disclosure}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => keepInPlace(() => setOpen((value) => !value))}
        className="flex min-w-0 items-start gap-2 rounded-md px-1.5 py-1 text-left text-ui hover:bg-hover"
      >
        <ChevronRight aria-hidden className={cx("mt-0.5 size-3.5 shrink-0", open && "rotate-90")} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={cx("max-w-[45%] font-medium", text)}>
              <Revealed text={item.name ?? "Subagent"} controls />
            </span>{" "}
            <span className={cx("min-w-0 flex-1 text-muted", text)}>
              <Revealed text={item.description} controls />
            </span>{" "}
            {item.depth !== null ? (
              <span className="shrink-0 text-meta text-muted">Depth {item.depth}</span>
            ) : null}{" "}
            <Badge className="shrink-0" variant={item.status === "running" ? "accent" : "neutral"}>
              {item.status}
            </Badge>
          </span>{" "}
          {progress ? (
            <span className={cx("block text-small text-muted", text)}>
              {count(progress.toolUses)} tools · {count(progress.tokens)} tokens
              {progress.lastTool !== null ? (
                <>
                  {" "}
                  · <Revealed text={progress.lastTool} controls />
                </>
              ) : null}
              {progress.summary !== null ? (
                <>
                  {" "}
                  · <Revealed text={progress.summary} controls />
                </>
              ) : null}
            </span>
          ) : null}
        </span>
      </button>
      {item.status === "running" && target ? (
        <Stop key={target.key} target={target} item={item} disclosure={disclosure} />
      ) : null}
      <div id={id} hidden={!open} className="col-span-full px-1.5">
        {open ? (
          <div className="ml-2 flex min-w-0 flex-col gap-1 border-l border-line-strong pl-3 wrap-anywhere">
            {item.result !== null ? <Markdown text={item.result} reveal /> : null}
            {item.resultCut ? <p className="text-small text-muted">Report cut short</p> : null}
            {item.status === "failed" && item.error !== undefined ? (
              <p className="text-small whitespace-pre-wrap text-error">
                <Revealed text={item.error} controls />
              </p>
            ) : null}
            {item.duration !== null ? (
              <p className="text-small text-muted">Duration {formatDuration(item.duration)}</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
