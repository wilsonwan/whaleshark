import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { isRequestVisible, isSessionVisible } from "./visible";
import { updateLayout, withSidebar } from "../layout/layout";
import type { MachinesStore } from "../machines/store";
import { openGuest, useGuestLinks } from "../guests";
import { useSource } from "../sessions";
import type { DesktopNotifications } from "../desktop";
import { watchNotifications } from "./watch";

const isShown = (session: string, request?: string) =>
  isSessionVisible(session) || (request !== undefined && isRequestVisible(session, request));

export function Notifications({
  desktop,
  machines,
}: {
  desktop: DesktopNotifications;
  machines: MachinesStore | null;
}) {
  const source = useSource();
  const guests = useGuestLinks();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    const showMissing = () => {
      updateLayout((state, window) => withSidebar({ ...state, drawer: null }, true, window));
      setMissing(true);
    };
    return watchNotifications(desktop, [source], machines, isShown, showMissing, (guest) =>
      openGuest(source, guests, guest),
    );
  }, [desktop, source, machines, guests]);
  return missing ? (
    <div
      role="alert"
      className="fixed bottom-3 left-3 z-50 flex items-center gap-2 rounded-card bg-fill-strong px-3 py-1.5 text-small text-primary"
    >
      This session no longer exists.
      <button
        type="button"
        aria-label="Dismiss"
        className="rounded-mark p-1 text-muted hover:bg-hover"
        onClick={() => setMissing(false)}
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  ) : null;
}
