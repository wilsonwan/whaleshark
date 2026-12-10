import {
  Archive,
  ArchiveRestore,
  AlarmClock,
  Mail,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  Sun,
} from "lucide-react";
import { MenuItem, MenuSubmenu } from "../ui/Menu";
import type { SessionSource } from "./data";
import type { Section, Session } from "./model";
import { mondayAtNine, tomorrowAtNine } from "./time";

const hour = 3_600_000;

/** The times the Snooze submenu offers, worked out when an item is chosen. */
export const snoozeChoices: ReadonlyArray<{ label: string; until: (now: number) => number }> = [
  { label: "For 1 hour", until: (now) => now + hour },
  { label: "For 3 hours", until: (now) => now + 3 * hour },
  { label: "Until tomorrow at 09:00", until: tomorrowAtNine },
  { label: "Until Monday at 09:00", until: mondayAtNine },
];

/** The items of a row's menu. Which items show depends on where the row is. */
export function RowMenuItems({
  session,
  section,
  source,
  onRename,
}: {
  session: Session;
  section: Section;
  source: SessionSource;
  onRename: () => void;
}) {
  const { id } = session;
  const listed = section === "needs-you" || section === "sessions";
  return (
    <>
      {listed ? (
        session.pinnedAt === null ? (
          <MenuItem icon={<Pin />} onClick={() => void source.pin(id)}>
            Pin
          </MenuItem>
        ) : (
          <MenuItem icon={<PinOff />} onClick={() => void source.unpin(id)}>
            Unpin
          </MenuItem>
        )
      ) : null}
      <MenuItem icon={<Pencil />} hint="F2" onClick={onRename}>
        Rename
      </MenuItem>
      {session.unread ? (
        <MenuItem icon={<MailOpen />} onClick={() => void source.markRead(id)}>
          Mark as read
        </MenuItem>
      ) : (
        <MenuItem icon={<Mail />} onClick={() => void source.markUnread(id)}>
          Mark as unread
        </MenuItem>
      )}
      {section === "sessions" ? (
        <MenuSubmenu label="Snooze" icon={<AlarmClock />}>
          {snoozeChoices.map((choice) => (
            <MenuItem
              key={choice.label}
              onClick={() => void source.snooze(id, choice.until(Date.now()))}
            >
              {choice.label}
            </MenuItem>
          ))}
        </MenuSubmenu>
      ) : null}
      {section === "snoozed" ? (
        <MenuItem icon={<Sun />} onClick={() => void source.wake(id)}>
          Wake now
        </MenuItem>
      ) : null}
      {section === "sessions" || section === "snoozed" ? (
        <MenuItem
          icon={<Archive />}
          disabled={section === "sessions" && session.state === "working"}
          onClick={() => void source.archive(id)}
        >
          Archive
        </MenuItem>
      ) : null}
      {section === "archived" ? (
        <MenuItem icon={<ArchiveRestore />} onClick={() => void source.unarchive(id)}>
          Unarchive
        </MenuItem>
      ) : null}
    </>
  );
}
