import { createContext, useContext, useEffect, useRef } from "react";
import { Markdown } from "../markdown";
import type { Outcome } from "../sessions";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { Elapsed } from "./Jobs";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import { Revealed } from "../ui/Revealed";
import type { SubagentItem } from "./model";
import { StopSubagent } from "./StopSubagent";
import { StatusIcon } from "./ToolLine";
import { formatDuration } from "./tools";

interface StopTarget {
  key: string;
  enabled: boolean;
  stop: (item: SubagentItem) => Promise<Outcome<void>> | undefined;
  /** Asks before it stops one. */
  confirm?: boolean;
}

export const SubagentStopContext = createContext<StopTarget | null>(null);

const statusLooks = {
  running: { icon: "running", words: "Running" },
  done: { icon: "done", words: "Done" },
  failed: { icon: "failed", words: "Failed" },
  stopped: { icon: "cancelled", words: "Stopped" },
} as const;

function LineEnd({ item: { status, duration, time } }: { item: SubagentItem }) {
  const { icon, words } = statusLooks[status];
  return (
    <span className="flex shrink-0 items-center gap-2 text-small text-muted" title={words}>
      <span className={status === "failed" || status === "stopped" ? undefined : "sr-only"}>
        {words}
      </span>
      {status === "running" ? (
        <Elapsed start={time} />
      ) : (
        duration !== null && <span>{formatDuration(duration)}</span>
      )}
      <StatusIcon status={icon} />
    </span>
  );
}

export function SubagentLine({
  item,
  shown,
}: {
  item: SubagentItem;
  /** Opens the line and brings it into view. Another object does so again. */
  shown?: object;
}) {
  const target = useContext(SubagentStopContext);
  const { open, trigger, panel } = useDisclosure(shown !== undefined);
  const disclosure = useRef<HTMLButtonElement>(null);
  const { progress } = item;
  useEffect(() => {
    if (shown) disclosure.current?.scrollIntoView?.({ block: "nearest" });
  }, [shown]);
  const text = open ? "whitespace-pre-wrap wrap-anywhere" : "truncate";

  return (
    <article className="-mx-1.5 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-y-1">
      <DisclosureButton
        ref={disclosure}
        {...trigger}
        className="flex min-w-0 items-start gap-2 rounded-row px-1.5 py-1 text-ui [&>svg]:mt-1"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={cx("max-w-[45%] text-small font-medium", text)}>
              <Revealed text={item.name ?? "Subagent"} controls />
            </span>{" "}
            <span className={cx("min-w-0 flex-1 text-muted", text)}>
              <Revealed text={item.description} controls />
            </span>{" "}
            <LineEnd item={item} />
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
      </DisclosureButton>
      {item.status === "running" && target ? (
        <StopSubagent
          key={target.key}
          name={item.name ?? "Subagent"}
          enabled={target.enabled}
          confirm={target.confirm}
          stop={() => target.stop(item)}
          fallbackFocus={disclosure}
        />
      ) : null}
      <div {...panel} className="col-span-full px-1.5">
        {open ? (
          <div className="ml-2 flex min-w-0 flex-col gap-1 border-l border-line-strong pl-3 wrap-anywhere">
            {item.result !== null ? <Markdown text={item.result} reveal /> : null}
            {item.resultCut ? <p className="text-small text-muted">Report cut short</p> : null}
            {item.status === "failed" && item.error !== undefined ? (
              <p className="text-small whitespace-pre-wrap text-error">
                <Revealed text={item.error} controls />
              </p>
            ) : null}
            {item.depth !== null ? (
              <p className="text-small text-muted">Depth {item.depth}</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
