import {
  Archive,
  ArchiveRestore,
  Clock,
  Mail,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  Sun,
} from "lucide-react";
import type { ReactNode } from "react";
import { WorktreeItems } from "../worktrees/SessionWorktree";
import { MenuItem, MenuSeparator, MenuSubmenu } from "../ui/Menu";
import type { RowAction, SessionSource } from "./data";
import type { Section, Session } from "./model";
import type { Outcome } from "./project-actions";
import { mondayAtNine, tomorrowAtNine } from "./time";

const hour = 3_600_000;

/** The times the Snooze submenu offers, worked out when an item is chosen. */
export const snoozeChoices: ReadonlyArray<{ label: string; until: (now: number) => number }> = [
  { label: "For 1 hour", until: (now) => now + hour },
  { label: "For 3 hours", until: (now) => now + 3 * hour },
  { label: "Until tomorrow at 09:00", until: tomorrowAtNine },
  { label: "Until Monday at 09:00", until: mondayAtNine },
];

export type RunAction = (action: RowAction, call: () => Promise<Outcome<void>>) => void;

/** The one list of what a person can do with a session, for its row and for its page. */
export function RowMenuItems({
  session,
  section,
  source,
  busy,
  run,
  snooze,
  onRename,
  invoker,
  renameKey,
  children,
}: {
  session: Session;
  section: Section;
  source: SessionSource;
  busy: boolean;
  run: RunAction;
  snooze: (until: number) => void;
  onRename: () => void;
  invoker: () => HTMLElement | null;
  renameKey?: string;
  /** The items of the page of the session. */
  children?: ReactNode;
}) {
  const { id } = session;
  const listed = section === "needs-you" || section === "sessions";
  const item = (action: RowAction, call: () => Promise<Outcome<void>>) => ({
    disabled: busy,
    onClick: () => run(action, call),
  });
  return (
    <>
      <MenuItem icon={<Pencil />} hint={renameKey} disabled={busy} onClick={onRename}>
        Rename
      </MenuItem>
      {listed ? (
        session.pinnedAt === null ? (
          <MenuItem icon={<Pin />} {...item("pin", () => source.pin(id))}>
            Pin
          </MenuItem>
        ) : (
          <MenuItem icon={<PinOff />} {...item("unpin", () => source.unpin(id))}>
            Unpin
          </MenuItem>
        )
      ) : null}
      {section === "sessions" ? (
        <MenuSubmenu label="Snooze" icon={<Clock />} disabled={busy}>
          {snoozeChoices.map((choice) => (
            <MenuItem
              key={choice.label}
              disabled={busy}
              onClick={() => snooze(choice.until(Date.now()))}
            >
              {choice.label}
            </MenuItem>
          ))}
        </MenuSubmenu>
      ) : null}
      {section === "snoozed" ? (
        <MenuItem icon={<Sun />} {...item("wake", () => source.wake(id))}>
          Wake now
        </MenuItem>
      ) : null}
      {children}
      {session.unread ? (
        <MenuItem icon={<MailOpen />} {...item("mark as read", () => source.markRead(id))}>
          Mark as read
        </MenuItem>
      ) : (
        <MenuItem icon={<Mail />} {...item("mark as unread", () => source.markUnread(id))}>
          Mark as unread
        </MenuItem>
      )}
      <WorktreeItems session={session} invoker={invoker} />
      {section === "needs-you" ? null : <MenuSeparator />}
      {section === "sessions" || section === "snoozed" ? (
        <MenuItem icon={<Archive />} {...item("archive", () => source.archive(id))}>
          Archive
        </MenuItem>
      ) : null}
      {section === "archived" ? (
        <MenuItem icon={<ArchiveRestore />} {...item("unarchive", () => source.unarchive(id))}>
          Unarchive
        </MenuItem>
      ) : null}
    </>
  );
}
