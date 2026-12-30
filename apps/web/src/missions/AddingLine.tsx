import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Progress } from "../ui/Progress";
import { Revealed } from "../ui/Revealed";
import { Isolated } from "./FileRow";
import type { AddingReport, AddingState, Adder, Answer } from "./library-add";
import { fileCount } from "./library-words";

const mostNamed = 10;

/** Announces a finished choice once, in whichever view first shows the result. */
export function Added({ said, adder }: { said: string; adder: Adder }) {
  const [words, say] = useState("");
  useEffect(() => {
    if (!said || adder.snapshot().said !== said) return;
    say(said);
    adder.spoken();
  }, [adder, said]);
  return (
    <p role="status" className="sr-only">
      {words}
    </p>
  );
}

/** How far the adding of files is, and what was not added. */
export function AddingLine({
  state: { step, report, said },
  adder,
  isOffline,
}: {
  state: AddingState;
  adder: Adder;
  isOffline: boolean;
}) {
  return (
    <>
      {step.kind === "idle" && <Added said={said} adder={adder} />}
      {step.kind === "comparing" && (
        <Line words="Looking through what you chose…">
          <Button size="small" onClick={adder.stop}>
            Stop
          </Button>
        </Line>
      )}
      {step.kind === "sending" && (
        <div role="group" aria-label="Adding files" className="flex min-w-0 flex-col gap-1.5">
          <Line words={`Adding ${step.at} of ${step.total}`} name={step.name}>
            <Button size="small" onClick={adder.stop}>
              Stop
            </Button>
          </Line>
          <Progress aria-label="Files added" value={((step.at - 1) / step.total) * 100} />
        </div>
      )}
      {(step.kind === "paused" || step.kind === "retry") && (
        <Line
          words={
            step.kind === "retry"
              ? step.message
              : `The connection was lost. ${step.added} of ${fileCount(step.total)} ${step.added === 1 ? "was" : "were"} added.`
          }
          isAlert
        >
          <Button size="small" variant="primary" disabled={isOffline} onClick={adder.goOn}>
            {step.kind === "retry" ? "Try again" : "Go on"}
          </Button>
          <Button size="small" onClick={adder.stop}>
            Dismiss
          </Button>
        </Line>
      )}
      {report && (
        <Report report={report} onDismiss={adder.dismissReport}>
          {step.kind === "idle" && adder.canRetry && (
            <Button size="small" variant="primary" disabled={isOffline} onClick={adder.retry}>
              Try again
            </Button>
          )}
        </Report>
      )}
    </>
  );
}

export function Line({
  words,
  name,
  isAlert = false,
  children,
}: {
  words: string;
  name?: string;
  isAlert?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role={isAlert ? "alert" : undefined}
      className="flex min-w-0 flex-wrap items-center gap-2 text-small"
    >
      <span className="flex min-w-0 flex-1 basis-32 gap-2">
        <span className={name === undefined ? "min-w-0" : "shrink-0 tabular-nums"}>{words}</span>
        {name !== undefined && <Isolated className="text-muted">{name}</Isolated>}
      </span>
      {children}
    </div>
  );
}

function Names({
  paths,
  className,
  canExpand = false,
}: {
  paths: readonly string[];
  className?: string;
  canExpand?: boolean;
}) {
  const [shown, setShown] = useState(mostNamed);
  const more = paths.length - shown;
  return (
    <ul className={className}>
      {paths.slice(0, shown).map((path, index) => (
        <li key={index} className="wrap-anywhere">
          <bdi>
            <Revealed text={path} controls />
          </bdi>
        </li>
      ))}
      {more > 0 && (
        <li>
          {canExpand ? (
            <Button size="small" variant="quiet" onClick={() => setShown(shown + mostNamed)}>
              Show {Math.min(more, mostNamed)} more
            </Button>
          ) : (
            `and ${more} more`
          )}
        </li>
      )}
    </ul>
  );
}

export const leftOutWords = (count: number) =>
  count === 1
    ? "1 hidden file or folder of packages was left out."
    : `${count} hidden files or folders of packages were left out.`;

export function Report({
  report: { refusals, notAdded, leftOut },
  isInForm = false,
  onDismiss,
  children,
}: {
  report: Pick<AddingReport, "refusals" | "notAdded" | "leftOut">;
  isInForm?: boolean;
  onDismiss: () => void;
  children?: ReactNode;
}) {
  const byReason = new Map<string, string[]>();
  for (const { path, reason } of notAdded) {
    const group = byReason.get(reason);
    if (group) group.push(path);
    else byReason.set(reason, [path]);
  }
  const isProblem = refusals.length > 0 || notAdded.length > 0;
  return (
    <div
      role={isProblem ? "alert" : "status"}
      className="flex min-w-0 flex-col items-start gap-2 rounded-card border border-line px-3.5 py-2.5 text-small"
    >
      {refusals.map((words, index) => (
        <p key={index} className="wrap-anywhere">
          <Revealed text={words} controls />
        </p>
      ))}
      {[...byReason].map(([reason, paths]) => (
        <div key={reason} className="min-w-0 self-stretch">
          <p className="wrap-anywhere">
            Not added: <Revealed text={reason} controls />
          </p>
          <Names paths={paths} className="text-muted" canExpand={isInForm} />
        </div>
      ))}
      {leftOut > 0 && <p>{leftOutWords(leftOut)}</p>}
      <div className="flex flex-wrap gap-2">
        {children}
        <Button size="small" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

/** Asks once what to do with files that are there already. */
export function ReplaceQuestion({
  taken,
  hasOthers,
  isInForm = false,
  opener,
  onAnswer,
}: {
  taken: readonly string[];
  hasOthers: boolean;
  /** Whether they are only in the form of a new project, where the old ones cannot come back. */
  isInForm?: boolean;
  opener: () => HTMLElement | null;
  onAnswer: (answer: Answer) => void;
}) {
  const replace = useRef<HTMLButtonElement>(null);
  const count = taken.length;
  const where = isInForm ? "in the list" : "here";
  const title =
    count > 1
      ? `${count} of these files are ${where} already`
      : hasOthers
        ? `1 of these files is ${where} already`
        : `This file is ${where} already`;
  return (
    <Dialog
      open
      title={<span className="whitespace-normal">{title}</span>}
      initialFocus={replace}
      finalFocus={() => opener() ?? true}
      onOpenChange={(open) => !open && onAnswer("cancel")}
      footer={
        <div className="flex min-w-0 flex-wrap justify-end gap-2">
          <Button variant="quiet" onClick={() => onAnswer("cancel")}>
            Cancel
          </Button>
          {hasOthers && <Button onClick={() => onAnswer("others")}>Only add the others</Button>}
          <Button ref={replace} variant="primary" onClick={() => onAnswer("replace")}>
            Replace
          </Button>
        </div>
      }
    >
      <Names paths={taken} className="flex flex-col gap-1" />
      {!isInForm && (
        <p className="text-muted">
          {count === 1 ? "The old one" : "The old ones"} can be brought back from Removed files.
        </p>
      )}
    </Dialog>
  );
}
