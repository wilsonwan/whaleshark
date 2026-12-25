import { createContext, useContext, useEffect, useRef } from "react";
import { Markdown } from "../markdown";
import type { Outcome } from "../sessions";
import { cx } from "../ui/classes";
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

interface SubagentLineProps {
  item: SubagentItem;
  /** Opens the line and brings it into view. Another object does so again. */
  shown?: object;
}

export function SubagentLine(props: SubagentLineProps) {
  const { on } = props.item;
  return on ? <AwaySubagentLine item={props.item} on={on} /> : <OwnSubagentLine {...props} />;
}

function OwnSubagentLine({ item, shown }: SubagentLineProps) {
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
              <Revealed text={item.description} controls />
            </span>{" "}
            <LineEnd item={item} />
          </span>{" "}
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
