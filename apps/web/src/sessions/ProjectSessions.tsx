import { useSavedSetting } from "../saved-settings";
import { pinSetting, sessionPins } from "./session-pins";
import { useState } from "react";
import { SettingsGroup } from "../settings";
import { Button } from "../ui/Button";
import { useSource, useSourceState } from "./data";
import type { JoinedProject } from "./joined";
import { arrange, type Section, type Session } from "./model";
import { openSession } from "./open";
import { ownSessions } from "./owner";
import { SessionRow } from "./SessionRow";
import { useMinuteClock } from "./minute-clock";

/** What shows before the person asks for the rest. */
const shownAtFirst = 10;
const sections = ["needs-you", "sessions", "snoozed"] as const satisfies readonly Section[];

/** The sessions of a project on all its computers that the person did not archive. */
export function ProjectSessions({ entry }: { entry: JoinedProject }) {
  const source = useSource();
  const state = useSourceState();
  const now = useMinuteClock();
  const [showsAll, showAll] = useState(false);
  const own = new Set(entry.projects.map(({ id }) => id));
  const isListed = ({ project, parent, archivedAt }: Session) =>
    own.has(project) && !parent && archivedAt === null;
  const arranged = arrange(ownSessions(state?.sessions).filter(isListed), now);
  const [saved] = useSavedSetting(pinSetting);
  const pins = sessionPins(state, saved);
  const compare = pins.compare("active");
  arranged.sessions.sort(compare);
  if (pins.ordered)
    arranged["needs-you"].sort((a, b) =>
      a.pinnedAt === null && b.pinnedAt === null ? 0 : compare(a, b),
    );
  const rows = sections.flatMap((section) =>
    arranged[section].map((session) => ({ session, section })),
  );
  if (!rows.length) return null;
  const shown = showsAll ? rows : rows.slice(0, shownAtFirst);
  return (
    <SettingsGroup title="Sessions">
      <ul
        aria-label={`Sessions in ${entry.name}`}
        className="mx-3.5 flex flex-col min-[1920px]:[--sidebar-glyph:--spacing(3)]"
        onKeyDown={(event) => {
          if (event.key === "Escape") event.currentTarget.blur();
        }}
      >
        {shown.map(({ session, section }, at) => (
          <li key={session.id} data-session={session.id} className="group/card">
            <SessionRow
              session={session}
              project={entry.name}
              section={section}
              worktree={session.worktree}
              machine={state?.machines.find(({ id }) => id === session.machine)}
              now={now}
              current={false}
              tabbable
              onOpen={() => openSession(source, session)}
              onSelect={() => openSession(source, session)}
              onContextMenu={() => {}}
              keys={{
                onNavigate: (key) => focusRow(shown[neighbour(key, at, shown.length)]?.session.id),
                onRename: () => {},
                onMenuKey: () => {},
                onToggleSelected: () => {},
                onExtendSelection: () => {},
                onSelectAll: () => {},
                onClearSelection: () => false,
              }}
            />
          </li>
        ))}
      </ul>
      {shown.length < rows.length && (
        <div className="px-2 pt-1">
          <Button onClick={() => showAll(true)}>{`Show all ${rows.length}`}</Button>
        </div>
      )}
    </SettingsGroup>
  );
}

function neighbour(key: string, at: number, count: number) {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return key === "ArrowUp" ? at - 1 : at + 1;
}

function focusRow(id: string | undefined) {
  const rows = document.querySelectorAll<HTMLElement>('[data-view="project"] [data-row-id]');
  [...rows].find((row) => row.dataset.rowId === id)?.focus();
}
