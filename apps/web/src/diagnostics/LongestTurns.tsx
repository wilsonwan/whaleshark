import { useEffect, useId, useState } from "react";
import { took, turnParts, type LongTurn } from "@whaleshark/protocol";
import { openSession, sessionTitle, useSource, useSourceState } from "../sessions";
import { closeSettings } from "../shell";
import { Button } from "../ui/Button";
import type { Merged } from "./merge";
import { partColour } from "./parts";
import { partsText, shortMoment } from "./words";

/** The session of a turn. Null when it is gone, and undefined until that is known. */
function useSessionOf(id: string) {
  const source = useSource();
  const session = useSourceState()?.sessions.find((one) => one.id === id);
  const [settled, setSettled] = useState<string>();
  useEffect(() => source.showReference(id, () => setSettled(id)), [source, id]);
  return session ?? (settled === id ? null : undefined);
}

function Parts({ turn, longest }: { turn: LongTurn; longest: number }) {
  return (
    <span
      role="img"
      aria-label={partsText(turn.parts)}
      className="flex h-2 gap-0.5 overflow-hidden rounded-[3px]"
      style={{ width: `${(100 * turn.ms) / longest}%` }}
    >
      {turnParts.map((part) =>
        turn.parts[part] ? (
          <span
            key={part}
            className="min-w-px basis-0"
            style={{ flexGrow: turn.parts[part], background: partColour(part) }}
          />
        ) : null,
      )}
    </span>
  );
}

function Steps({ turn }: { turn: LongTurn }) {
  const share = (ms: number) => `${(100 * ms) / turn.ms}%`;
  return (
    <ul className="flex flex-col gap-1.5 text-small">
      {turn.steps.map(({ name, part, ms, bars }) => (
        <li
          key={name}
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_5.5rem] items-center gap-3 @xl:grid-cols-[minmax(0,1fr)_minmax(0,3.4fr)_5.5rem]"
        >
          <span className="text-muted">{name}</span>
          <span aria-hidden className="relative h-2">
            {bars.map(([from, to]) => (
              <span
                key={from}
                className="absolute h-full min-w-0.5 rounded-[2px]"
                style={{ left: share(from), width: share(to - from), background: partColour(part) }}
              />
            ))}
          </span>
          <span className="text-right whitespace-nowrap">{took(ms)}</span>
        </li>
      ))}
    </ul>
  );
}

function Turn({
  turn,
  longest,
  place,
}: {
  turn: LongTurn;
  longest: number;
  place: string | undefined;
}) {
  const source = useSource();
  const session = useSessionOf(turn.session);
  const [open, setOpen] = useState(false);
  const steps = useId();
  const title =
    session === undefined ? "…" : session === null ? "A deleted session" : sessionTitle(session);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? steps : undefined}
        onClick={() => setOpen(!open)}
        className="flex w-full flex-col gap-1.5 rounded-row px-3.5 py-2 text-left transition-colors hover:bg-hover"
      >
        <span className="flex w-full items-baseline justify-between gap-4 text-ui">
          <span className="min-w-0 truncate">{title}</span>
          <span className="shrink-0">
            {took(turn.ms)}
            {turn.running && " so far"}
          </span>
        </span>
        <Parts turn={turn} longest={longest} />
        <span className="text-small text-muted">
          {place ? `${place}, ` : ""}
          {shortMoment(turn.start)}
        </span>
      </button>
      {open && (
        <div id={steps} className="flex flex-col items-start gap-3 px-3.5 pt-2 pb-3 *:first:w-full">
          <Steps turn={turn} />
          {session && (
            <Button
              size="small"
              onClick={() => {
                closeSettings();
                openSession(source, session);
              }}
            >
              Open the session
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

export function LongestTurns({ turns, several }: { turns: Merged["turns"]; several: boolean }) {
  const longest = Math.max(...turns.map(({ turn }) => turn.ms));
  return (
    <ul>
      {turns.map(({ machine, name, turn }) => (
        <Turn
          key={`${machine} ${turn.session} ${turn.start}`}
          turn={turn}
          longest={longest}
          place={several ? name : undefined}
        />
      ))}
    </ul>
  );
}
