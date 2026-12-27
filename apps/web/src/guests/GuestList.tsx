import { useState } from "react";
import { aheadText, agoText, useMinuteClock } from "../sessions";
import { Button } from "../ui/Button";
import type { Guest, GuestLinks, Made } from "./links";
import { MadeLink } from "./MadeLink";
import { standing } from "./words";

/** The people who can look in, each with the way to take that back. */
export function GuestList({
  links,
  guests,
  titleOf,
}: {
  links: GuestLinks;
  guests: readonly Guest[];
  /** Names the session of each guest, where they are of more than one. */
  titleOf?: (guest: Guest) => string;
}) {
  const now = useMinuteClock();
  const [made, setMade] = useState<Made>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const run = async (
    guest: Guest,
    act: () => Promise<{ problem: string } | { value: unknown }>,
  ) => {
    setBusy(guest.id);
    setProblem(undefined);
    setMade(undefined);
    const answer = await act();
    setBusy(undefined);
    if ("problem" in answer) setProblem(answer.problem);
  };
  const renew = (guest: Guest) =>
    run(guest, async () => {
      const answer = await links.renew(guest);
      if ("value" in answer) setMade(answer.value);
      return answer;
    });
  if (!guests.length && !made && !problem) return null;
  return (
    <>
      {made ? <MadeLink made={made} isInList /> : null}
      {problem === undefined ? null : (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {problem}
        </p>
      )}
      <ul className="flex flex-col">
        {guests.map((guest) => {
          const { id, name, until, watching } = guest;
          return (
            <li key={id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
              <div className="flex min-w-32 flex-1 flex-col wrap-anywhere">
                <span className="text-ui">{name}</span>
                {titleOf ? <span className="text-small text-muted">{titleOf(guest)}</span> : null}
                <span className="flex flex-wrap gap-x-2 text-small text-muted">
                  <span className={watching ? "text-working" : undefined}>
                    {standing(guest, (time) => agoText(time, now))}
                  </span>
                  <span>Ends {aheadText(until, now)}</span>
                </span>
                {guest.problem === undefined ? null : (
                  <span className="text-small text-appr-badge-fg">{guest.problem}</span>
                )}
              </div>
              <span className="ml-auto flex items-center gap-1.5">
                {guest.link ? (
                  <Button
                    size="small"
                    aria-label={`New link for ${name}`}
                    disabled={busy !== undefined}
                    onClick={() => void renew(guest)}
                  >
                    New link
                  </Button>
                ) : null}
                <Button
                  size="small"
                  aria-label={`Take back the link of ${name}`}
                  disabled={busy === id}
                  onClick={() => void run(guest, () => links.takeBack(guest))}
                >
                  Take back
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
