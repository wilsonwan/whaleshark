import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { currentView, getHistory } from "../history/history";
import { updateLayout, withSidebar } from "../layout/layout";
import type { MachinesStore } from "../machines/store";
import { openGuest, useGuestLinks } from "../guests";
import { useSource } from "../sessions";
import type { DesktopNotifications } from "../desktop";
import { watchNotifications } from "./watch";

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
    function openKey() {
      const view = currentView(getHistory());
      if (view.kind === "mission") {
        const scope = source.forMachine?.(view.machine) ?? source;
        const chat = scope.missions?.snapshot().rows.get(view.id)?.data.session;
        return chat ? view.machine + "/" + chat : undefined;
      }
      if (source.forMachine && view.kind === "session") return view.id;
      const status = source.getConnection();
      if (view.kind === "session" && status.source === "server")
        return status.state.machine + "/" + view.id;
    }
    const showMissing = () => {
      updateLayout((state, window) => withSidebar({ ...state, drawer: null }, true, window));
      setMissing(true);
    };
    return watchNotifications(desktop, [source], machines, openKey, showMissing, (guest) =>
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
