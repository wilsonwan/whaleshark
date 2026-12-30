import { useEffect, useId, useRef, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { AgentMark } from "../agent-line";
import { plainText } from "../git";
import { useSeveralMachines } from "../machines";
import { ProjectIcon } from "../projects";
import {
  displayTitle,
  leaveVisits,
  listFamilies,
  markVisit,
  openVisit,
  projectName,
  runningBelow,
  sectionOf,
  type Session,
  StateMark,
  TitleText,
  useMinuteClock,
  useSourceState,
  useVisitChoice,
  type VisitChoice,
  waitingBelow,
} from "../sessions";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { KeyHint } from "../ui/KeyHint";

function Visit({
  session,
  isOpen,
  isChosen,
  id,
  onOpen,
  onPointerMove,
}: {
  session: Session;
  isOpen: boolean;
  isChosen: boolean;
  id: string;
  onOpen: () => void;
  onPointerMove: (event: PointerEvent) => void;
}) {
  const state = useSourceState();
  const several = useSeveralMachines();
  const now = useMinuteClock();
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (isChosen) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [isChosen]);
  const folder = projectName(state, session.project);
  const waiting = waitingBelow(runningBelow(listFamilies(state?.sessions), session.id));
  const stands = session.unread || !!session.request || !!waiting;
  const computer = several && state?.machines.find(({ id }) => id === session.machine)?.name;
  return (
    <li
      ref={row}
      id={id}
      role="option"
      aria-selected={isChosen}
      data-visit={session.id}
      className={cx(
        "flex cursor-default items-center gap-2.5 rounded-row px-2.5 py-1.5 select-none",
        isChosen && "bg-hover",
      )}
      onPointerMove={onPointerMove}
      onClick={onOpen}
    >
      <ProjectIcon own project={session.project} name={folder} size="size-5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cx(
            "truncate text-ui",
            stands && "font-semibold",
            !session.title && "text-muted",
          )}
        >
          <TitleText title={session.title} />
        </span>
        <span className="truncate text-small text-muted">
          <bdi>{folder}</bdi>
          {computer && (
            <>
              {" · "}
              <bdi>{computer}</bdi>
            </>
          )}
        </span>
      </span>
      {isOpen && <Badge className="shrink-0">Open</Badge>}
      <AgentMark agent={session.agent} size="size-3.5" />
      <span className="flex w-12 shrink-0 justify-end">
        <StateMark
          session={session}
          section={sectionOf(session, now)}
          now={now}
          waiting={waiting}
        />
      </span>
    </li>
  );
}

function VisitList({ choice: { rows, open, chosen, pressed } }: { choice: VisitChoice }) {
  const heading = useId();
  const pointer = useRef<{ x: number; y: number }>(undefined);
  const current = useSourceState()?.sessions;
  function follow(index: number, { clientX: x, clientY: y }: PointerEvent) {
    const before = pointer.current;
    pointer.current = { x, y };
    if (before && (before.x !== x || before.y !== y)) markVisit(index);
  }
  return (
    <div
      data-visits
      className="fixed inset-0 z-50 flex items-center justify-center"
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (event.target === event.currentTarget) leaveVisits();
      }}
    >
      <div className="floating-layer flex max-h-[60dvh] w-[min(480px,100vw-2rem)] flex-col overflow-hidden rounded-dialog">
        <h2 id={heading} className="shrink-0 px-4 pt-3 pb-1.5 text-small font-medium text-muted">
          Last visited
        </h2>
        <ul
          role="listbox"
          aria-labelledby={heading}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-1.5 pb-1.5"
        >
          {rows.map((row, index) => (
            <Visit
              key={row.id}
              id={`${heading}-${index}`}
              session={current?.find(({ id }) => id === row.id) ?? row}
              isOpen={row.id === open}
              isChosen={index === chosen}
              onOpen={() => openVisit(index)}
              onPointerMove={(event) => follow(index, event)}
            />
          ))}
        </ul>
        <p className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-small text-muted">
          <span className="flex items-center">
            {pressed.ctrl && <KeyHint>Ctrl</KeyHint>}
            {pressed.alt && <KeyHint className={cx(pressed.ctrl && "ms-1")}>Alt</KeyHint>}
            <span>: let go to open</span>
          </span>
          <span className="flex items-center">
            <KeyHint>Esc</KeyHint>
            <span>: cancel</span>
          </span>
        </p>
      </div>
    </div>
  );
}

export function LastVisited() {
  const choice = useVisitChoice();
  const chosen = choice?.rows[choice.chosen];
  return (
    <>
      <p aria-live="assertive" className="sr-only">
        {chosen && plainText(displayTitle(chosen.title))}
      </p>
      {choice && createPortal(<VisitList choice={choice} />, document.body)}
    </>
  );
}
