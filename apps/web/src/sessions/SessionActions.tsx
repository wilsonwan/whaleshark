import { useState, type ReactNode } from "react";
import { Archive, Clock, Pin, PinOff } from "lucide-react";
import { Menu, MenuItem } from "../ui/Menu";
import { useSource } from "./data";
import type { Session } from "./model";
import { snoozeChoices } from "./RowMenu";

const action =
  "grid h-6 w-6 place-items-center rounded-row hover:bg-fill-strong hover:text-primary disabled:opacity-45";

export function SessionActions({
  session,
  children,
  enabled,
  active,
  busy,
  canArchive,
  pinned,
  puttable,
  pin,
  snooze,
  archive,
}: {
  session: Session;
  children: ReactNode;
  enabled: boolean;
  active: boolean;
  busy: boolean;
  canArchive: boolean;
  pinned: boolean;
  /** Whether it can be put away: snoozed or archived. */
  puttable: boolean;
  pin: () => void;
  snooze: (until: number) => void;
  archive: () => void;
}) {
  const source = useSource();
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const pinName = pinned ? "Unpin" : "Pin";
  return (
    <div
      className="session-card group/card relative min-w-0 flex-1"
      data-actions={enabled && (open || keyboardFocus) ? "" : undefined}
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
            "quick-actions absolute top-1.25 right-1 hidden h-6 items-center rounded-row text-muted [&_svg]:size-3.5 " +
            (active ? "bg-chosen" : "bg-hover")
          }
        >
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
          {puttable && (
            <>
              <Menu
                align="end"
                open={open}
                onOpenChange={setOpen}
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
                {snoozeChoices(source, [session]).map((choice) => (
                  <MenuItem
                    key={choice.label}
                    disabled={busy}
                    onClick={() => snooze(choice.until(Date.now()))}
                  >
                    {choice.label}
                  </MenuItem>
                ))}
              </Menu>
              <button
                type="button"
                className={action}
                aria-label="Archive"
                disabled={busy || !canArchive}
                title={canArchive ? "Archive" : "Wait for the session to finish before archiving"}
                onClick={archive}
              >
                <Archive aria-hidden />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
