import { FindContext, FoundEntry } from "./ConversationFind";
import { memo, useContext } from "react";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { FileActivity } from "./EditCards";
import { TimelineEntry } from "./Items";
import { rowKey } from "./keep-rows";
import type { Mode } from "./reader";
import { activityOf, failedSteps, hasFailed, itemsOf, type StepRow, type WorkRow } from "./work";
import { useWaitingSteps } from "./waiting";
import { WorkLine } from "./WorkLine";

export interface RowLook {
  mode: Mode;
  reasoning: boolean;
  /** The time the view opened, which decides how times read. */
  now: number;
}

export function TurnDivider({ words }: { words: string }) {
  return (
    <p className="truncate text-center text-meta text-muted">
      <Revealed text={words} />
    </p>
  );
}

/** One item or one group of file calls. A change of `mode` or `reasoning` starts it anew. */
export const StepView = memo(function StepView({
  row,
  mode,
  reasoning,
  now,
  tight = row.tight,
  alone = false,
  inWork = false,
  quiet = false,
  target = false,
  firstSince = null,
}: RowLook & {
  row: StepRow;
  tight?: boolean;
  /** Whether it is all that its work line opens to. */
  alone?: boolean;
  /** Whether it is one of the steps under a work line. */
  inWork?: boolean;
  /** Whether a failed step starts closed. */
  quiet?: boolean;
  /** Marked as the place the person asked to go to. */
  target?: boolean;
  /** When the person wrote last, where the first threads of a project may stand. */
  firstSince?: number | null;
}) {
  const find = useContext(FindContext);
  if (row.kind === "entry" && find.matches.get(row.item.id)?.rev === row.item.rev)
    return (
      <FoundEntry item={row.item} selection={find}>
        {row.item.kind === "page" ? <TimelineEntry item={row.item} now={now} /> : null}
      </FoundEntry>
    );
  const full = mode === "Full" || alone;
  if (row.kind === "files") {
    return (
      <div
        data-seq={row.calls[0]!.seq}
        className={cx("min-w-0", tight && "-mt-3", inWork && "work-step")}
      >
        <FileActivity key={mode} calls={row.calls} full={full} quiet={quiet} />
      </div>
    );
  }
  const { item, divider, closing, above, below, suggested } = row;
  return (
    <>
      {divider && <TurnDivider words={divider} />}
      <TimelineEntry
        key={item.kind === "thinking" ? String(reasoning) : item.kind === "tool" ? mode : item.id}
        item={item}
        tight={tight}
        inWork={inWork}
        appOnly={mode === "Minimal" && !inWork}
        now={now}
        full={full}
        quiet={quiet}
        reasoning={reasoning}
        target={target}
        closing={closing}
        above={above}
        below={below}
        suggested={suggested}
        firstSince={firstSince}
      />
    </>
  );
});

export const WorkView = memo(function WorkView({
  row: { steps },
  working = false,
  newest = false,
  since,
  toggled,
  onToggle,
  ...look
}: RowLook & {
  row: WorkRow;
  /** Whether the agent is at work. */
  working?: boolean;
  /** Whether the conversation ends with these steps. */
  newest?: boolean;
  /** When the turn started, in milliseconds since the epoch. */
  since?: number | undefined;
  /** The items whose steps the person opened or closed. */
  toggled: ReadonlyMap<string, boolean>;
  onToggle: (steps: readonly StepRow[], open: boolean) => void;
}) {
  const waiting = useWaitingSteps();
  const minimal = look.mode === "Minimal";
  const items = steps.flatMap(itemsOf);
  const chosen = items.find((item) => toggled.has(item.id));
  const open = chosen
    ? toggled.get(chosen.id)!
    : !minimal &&
      look.reasoning &&
      items.some((item) => item.kind === "thinking" && item.text !== "");
  const visible = open
    ? steps
    : minimal
      ? steps.filter((step) =>
          itemsOf(step).some(
            (item) => item.kind === "tool" && (hasFailed(item) || waiting.has(item.id)),
          ),
        )
      : failedSteps(steps);
  return (
    <>
      <WorkLine
        steps={minimal ? visible : steps}
        minimal={minimal}
        live={working && (newest || activityOf(steps, waiting) !== null)}
        since={since}
        open={open}
        onToggle={() => onToggle(steps, !open)}
      />
      {visible.map((step) => (
        <StepView
          key={rowKey(step)}
          row={step}
          {...look}
          reasoning={minimal ? open : look.reasoning}
          tight
          inWork
          alone={open && steps.length === 1}
          quiet={!open}
        />
      ))}
    </>
  );
});
