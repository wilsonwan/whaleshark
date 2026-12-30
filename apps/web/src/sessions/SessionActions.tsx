import { useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Clock, Pin, PinOff, Sun } from "lucide-react";
import { Menu, unlessInDialog } from "../ui/Menu";
import type { Section, Session } from "./model";
import { actionNames, type QuickAction } from "./selection";
import { SnoozeItems } from "./SnoozeItems";
import type { SnoozeUntil } from "./snooze-times";

const action =
  "grid h-6 w-6 place-items-center rounded-row hover:bg-fill-strong hover:text-primary disabled:opacity-45";

export function SessionActions({
  session,
  section,
  children,
  enabled,
  active,
  busy,
  canArchive,
  preview,
  pin,
  snooze,
  quick,
}: {
  session: Session;
  section: Section;
  children: ReactNode;
  enabled: boolean;
  active: boolean;
  busy: boolean;
  canArchive: boolean;
  preview?: QuickAction;
  pin: () => void;
  snooze: (until: SnoozeUntil) => void;
  quick: (action: QuickAction) => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const pinned = session.pinnedAt !== null;
  const pinName = pinned ? "Unpin" : "Pin";
  const operation =
    section === "archived" ? "unarchive" : section === "snoozed" ? "wake" : "archive";
  const Icon = operation === "archive" ? Archive : operation === "wake" ? Sun : ArchiveRestore;
  const blocked = operation !== "wake" && !canArchive;
  return (
    <div
      className="session-card group/card relative min-w-0 flex-1"
      data-actions={enabled && (open || keyboardFocus || preview) ? "" : undefined}
      onPointerEnter={() => setMounted(true)}
      onFocus={(event) => {
        setMounted(true);
        setKeyboardFocus(event.target.matches(":focus-visible"));
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false);
      }}
    >
      {children}
      {enabled && mounted && (
        <div
          className={
            "quick-actions absolute top-0 right-6 hidden h-6 items-center rounded-row text-muted [&_svg]:size-3.5 " +
            (preview ? "opacity-0" : active ? "bg-chosen" : "bg-hover")
          }
        >
          {(section === "sessions" || section === "needs-you") && (
            <button
              type="button"
              className={action}
              aria-label={pinName}
              title={pinName}
              disabled={busy}
              onClick={pin}
            >
              {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
            </button>
          )}
          {section === "sessions" && (
            <Menu
              align="end"
              open={open}
              onOpenChange={setOpen}
              finalFocus={unlessInDialog}
              trigger={
                <button
                  type="button"
                  className={action}
                  aria-label="Snooze"
                  title="Snooze"
                  disabled={busy}
                >
                  <Clock aria-hidden />
                </button>
              }
            >
              <SnoozeItems sessions={[session]} disabled={busy} snooze={snooze} />
            </Menu>
          )}
          {section !== "needs-you" && (
            <button
              type="button"
              className={action + " touch-none select-none"}
              data-quick={operation}
              aria-label={actionNames[operation]}
              disabled={busy || blocked}
              title={
                blocked
                  ? "Wait for the session and its subagents to finish"
                  : actionNames[operation]
              }
              onClick={() => quick(operation)}
            >
              <Icon aria-hidden />
            </button>
          )}
        </div>
      )}
      {preview && (
        <span
          aria-hidden
          data-preview={preview}
          className="pointer-events-none absolute top-px right-px z-2 rounded-row bg-accent-soft px-1.5 py-0.5 text-small font-medium text-accent"
        >
          {actionNames[preview]}
        </span>
      )}
    </div>
  );
}
