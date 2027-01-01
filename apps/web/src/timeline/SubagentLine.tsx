import { createContext, useContext, useEffect, useRef } from "react";
import { Markdown } from "../markdown";
import type { Outcome } from "../sessions";
import { cx } from "../ui/classes";
import { cut } from "../ui/cut";
import { count } from "../ui/count";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import { Revealed } from "../ui/Revealed";
import type { SubagentItem } from "./model";
import { StopSubagent } from "./StopSubagent";
import { StepIcon, stepPanel } from "./Step";
import { AwaySubagentLine } from "./AwaySubagentLine";
import { LineEnd, statusLooks } from "./SubagentEnd";

interface StopTarget {
  key: string;
  enabled: boolean;
  stop: (item: SubagentItem) => Promise<Outcome<void>> | undefined;
  /** Asks before it stops one. */
  confirm?: boolean;
}

export const SubagentStopContext = createContext<StopTarget | null>(null);

/** Opens a read-only subagent in the Subagents tab. The view around a conversation gives it. */
export const SubagentOpenContext = createContext<((id: string) => void) | null>(null);

interface SubagentLineProps {
  item: SubagentItem;
  /** Opens the line and brings it into view. Another object does so again. */
  shown?: object;
  inspect?: () => void;
}

export function SubagentLine(props: SubagentLineProps) {
  const { on } = props.item;
  return on ? <AwaySubagentLine item={props.item} on={on} /> : <OwnSubagentLine {...props} />;
}

function OwnSubagentLine({ item, shown, inspect }: SubagentLineProps) {
  const target = useContext(SubagentStopContext);
  const openTask = useContext(SubagentOpenContext);
  const { open, trigger, panel } = useDisclosure(shown !== undefined);
  const disclosure = useRef<HTMLButtonElement>(null);
  const { progress } = item;
  useEffect(() => {
    if (shown) disclosure.current?.scrollIntoView?.({ block: "nearest" });
  }, [shown]);
  const preview = item.result || item.steps?.at(-1)?.label || item.error;
  const text = open ? "whitespace-pre-wrap wrap-anywhere" : "truncate";

  return (
    <article className="-mx-1.5 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-y-1">
      <DisclosureButton
        ref={disclosure}
        {...trigger}
        onClick={inspect ?? trigger.onClick}
        arrow={false}
        className="flex min-w-0 items-start gap-2 rounded-row px-1.5 py-1.5 text-small [&>svg]:mt-0.5"
      >
        <StepIcon kind="subagent" status={statusLooks[item.status].icon} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={cx("max-w-[45%]", text)}>
              <Revealed text={item.name ?? "Subagent"} controls />
            </span>{" "}
            <span className={cx("min-w-0 flex-1 text-muted", text)}>
              <Revealed text={item.description || item.task || ""} controls />
              {item.model && item.model !== item.description && (
                <>
                  {" "}
                  · <Revealed text={item.model} controls />
                </>
              )}
            </span>{" "}
            <LineEnd item={item} />
          </span>{" "}
          {!open && preview && (
            <span className="block truncate text-muted">
              <Revealed text={cut(preview.replace(/\s+/gu, " "), 160)} controls />
            </span>
          )}
          {progress ? (
            <span className={cx("block text-muted", text)}>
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
      <div {...panel} className={cx("col-span-full", stepPanel)}>
        {open ? (
          <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
            {!item.child && (shown || item.description || item.task || item.result) && (
              <div className="flex items-center justify-between gap-1 text-small text-muted">
                Read-only subagent
                {!shown && target && openTask && (
                  <button
                    className="hover:underline"
                    type="button"
                    onClick={() => openTask(item.id)}
                  >
                    Open in Subagents
                  </button>
                )}
              </div>
            )}
            {(shown || item.task) && (
              <details>
                <summary className="cursor-pointer py-1 font-medium">Assignment</summary>
                <p className="whitespace-pre-wrap">
                  <Revealed text={item.task ?? item.description} controls />
                </p>
              </details>
            )}
            {item.steps?.length ? (
              <details>
                <summary className="cursor-pointer py-1 font-medium">
                  Steps ({item.steps.length})
                </summary>
                <ol className="flex flex-col gap-2 py-2">
                  {item.steps.map((step, index) => (
                    <li key={index} className="flex justify-between gap-2 text-small">
                      <Revealed text={step.label} controls />
                      <span className="shrink-0 text-muted">{statusLooks[step.status].words}</span>
                    </li>
                  ))}
                </ol>
              </details>
            ) : shown ? (
              <p className="text-small text-muted">No individual steps reported</p>
            ) : null}
            {item.stepsCut && <p className="text-small text-muted">Earlier steps omitted</p>}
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

export { Elapsed } from "./Jobs";
