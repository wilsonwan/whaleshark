import { Eye } from "lucide-react";
import { useEffect, useState } from "react";
import type { Session } from "../sessions";
import { cx } from "../ui/classes";
import { Popover } from "../ui/Popover";
import { showGuests, useAsked } from "./asked";
import { useGuests, useWatched } from "./context";
import { GuestList } from "./GuestList";

/** Stands in the head of a session while somebody can look in, and lists them. */
export function GuestEye({ session: { id } }: { session: Session }) {
  const now = useGuests();
  const [isOpen, setOpen] = useState(false);
  const isAsked = useAsked().showing === id;
  const guests = now?.picture.guests.filter(({ session }) => session === id) ?? [];
  const isThere = guests.length > 0;
  useEffect(() => {
    if (!isAsked || !isThere) return;
    setOpen(true);
    showGuests(null);
  }, [isAsked, isThere]);
  if (!now || (!isThere && !isOpen)) return null;
  const count = guests.length;
  const isWatched = guests.some(({ watching }) => watching > 0);
  const label = `${count} ${count === 1 ? "guest" : "guests"} can look in${isWatched ? ", watching now" : ""}`;
  return (
    <Popover
      open={isOpen}
      onOpenChange={setOpen}
      side="bottom"
      size="large"
      label="Guests"
      trigger={
        <button
          type="button"
          aria-label={label}
          title={label}
          data-watched={isWatched || undefined}
          className={cx(
            "inline-flex h-(--icon-button-size) shrink-0 items-center gap-1 rounded-(--icon-button-radius) px-1.5 text-small transition-colors hover:bg-hover",
            isWatched ? "text-working" : "text-muted",
          )}
        >
          <Eye aria-hidden className="size-(--icon-button-icon) stroke-[1.75]" />
          {count}
        </button>
      }
    >
      <h2 className="text-ui font-semibold">Who can look in</h2>
      {isThere ? null : <p className="text-small text-muted">Nobody can look in now.</p>}
      <GuestList links={now.links} guests={guests} />
    </Popover>
  );
}

/** Marks the row of a session while somebody watches it. */
export function WatchedMark({ session }: { session: string }) {
  if (!useWatched(session)) return null;
  return (
    <span title="A guest watches now" className="flex text-working">
      <Eye role="img" aria-label="A guest watches now" className="size-3.5" />
    </span>
  );
}
