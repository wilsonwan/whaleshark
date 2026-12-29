import { X } from "lucide-react";
import type { ReactNode } from "react";
import { focusComposer } from "../../composer";
import { sessionTitle, useSourceState } from "../../sessions";
import { Button } from "../../ui/Button";
import { IconButton } from "../../ui/IconButton";
import { Revealed } from "../../ui/Revealed";
import { isAway, type ThreadDesk, useOnStore } from "../thread-desk";
import { type Moving, useMover } from "./mover";

const mostNamed = 5;

/** How far the sessions of a new project are, and which of them did not move, above its chat. */
export function MovingLines({ desk, chat }: { desk: ThreadDesk; chat: string }) {
  const { step, tooHigh, notMoved, said, mover } = useMover(desk.store, desk.mission);
  const isOff = useOnStore(desk, isAway) ?? false;
  const toChat = (act: () => void) => () => {
    act();
    focusComposer(chat);
  };
  const reasons = new Map<string, Moving[]>();
  for (const { session, reason } of notMoved)
    reasons.set(reason, [...(reasons.get(reason) ?? []), session]);
  return (
    <>
      <p role="status" className="sr-only">
        {said}
      </p>
      {step && (
        <Box label="Moving sessions">
          <p className="tabular-nums">
            Moving {step.at} of {step.total} {step.total === 1 ? "session" : "sessions"}…
          </p>
        </Box>
      )}
      {!step && tooHigh.length > 0 && (
        <Box
          label="Sessions that may do more than the project"
          isAlert
          buttons={
            <>
              <Button size="small" onClick={toChat(mover.leave)}>
                Leave them
              </Button>
              <Button
                size="small"
                variant="primary"
                disabled={isOff}
                focusableWhenDisabled
                onClick={toChat(mover.moveAndLower)}
              >
                Move and lower them
              </Button>
            </>
          }
        >
          <p>
            Not moved yet, because {tooHigh.length === 1 ? "it may" : "they may"} do more than the
            project allows: <Titles sessions={tooHigh} />. Moving lowers{" "}
            {tooHigh.length === 1 ? "its permission" : "their permission"} to that of the project. A
            session that leaves again keeps it.
          </p>
        </Box>
      )}
      {!step && notMoved.length > 0 && (
        <Box
          label="Sessions that did not move"
          isAlert
          buttons={
            <>
              <Button
                size="small"
                disabled={isOff}
                focusableWhenDisabled
                onClick={toChat(mover.tryAgain)}
              >
                Try again
              </Button>
              <IconButton label="Dismiss" icon={<X />} onClick={toChat(mover.dismiss)} />
            </>
          }
        >
          {[...reasons].map(([reason, sessions]) => (
            <p key={reason}>
              Not moved: <Titles sessions={sessions} />. <Revealed text={reason} controls />
            </p>
          ))}
        </Box>
      )}
    </>
  );
}

function Titles({ sessions }: { sessions: readonly Moving[] }) {
  const rows = useSourceState()?.sessions ?? [];
  const more = sessions.length - mostNamed;
  return (
    <span className="text-primary">
      {sessions.slice(0, mostNamed).map(({ id, title }, index) => {
        const row = rows.find((one) => one.id === id);
        return (
          <span key={id}>
            {index > 0 && ", "}“<Revealed text={row ? sessionTitle(row) : title} />”
          </span>
        );
      })}
      {more > 0 && ` and ${more} more`}
    </span>
  );
}

function Box({
  label,
  isAlert = false,
  buttons,
  children,
}: {
  label: string;
  isAlert?: boolean;
  buttons?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-sheet border border-line-strong bg-fill py-2 pr-2.5 pl-4 text-muted"
    >
      <div
        role={isAlert ? "alert" : undefined}
        className="flex min-w-0 flex-1 basis-60 flex-col gap-1 wrap-anywhere"
      >
        {children}
      </div>
      {buttons && <span className="flex shrink-0 items-center gap-1">{buttons}</span>}
    </div>
  );
}
