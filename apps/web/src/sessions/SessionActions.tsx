import { useState, type ReactNode } from "react";
import { Archive, Clock } from "lucide-react";
import { Menu, MenuItem } from "../ui/Menu";
import { snoozeChoices } from "./RowMenu";
export function SessionActions({
  children,
  enabled,
  active,
  busy,
  canArchive,
  snooze,
  archive,
}: {
  children: ReactNode;
  enabled: boolean;
  active: boolean;
  busy: boolean;
  canArchive: boolean;
  snooze: (until: number) => void;
  archive: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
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
            "quick-actions absolute top-1 right-1.5 hidden h-7 items-center rounded-row text-meta text-muted [&_svg]:size-3.5 " +
            (active ? "bg-chosen" : "bg-hover")
          }
        >
          <Menu
            align="end"
            open={open}
            onOpenChange={setOpen}
            trigger={
              <button
                type="button"
                className="grid h-7 w-[22px] place-items-center rounded-row hover:bg-fill-strong hover:text-primary"
                aria-label="Snooze"
                title="Snooze"
                disabled={busy}
              >
                <Clock aria-hidden />
              </button>
            }
          >
            {snoozeChoices.map((choice) => (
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
            className="flex h-7 items-center gap-1 rounded-row px-1 hover:bg-fill-strong hover:text-primary disabled:opacity-45"
            disabled={busy || !canArchive}
            title={canArchive ? undefined : "Wait for the session to finish before archiving"}
            onClick={archive}
          >
            <Archive aria-hidden />
            Archive
          </button>
        </div>
      )}
    </div>
  );
}
