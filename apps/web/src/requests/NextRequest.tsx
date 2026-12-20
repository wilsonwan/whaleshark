import { Button } from "@base-ui/react/button";
import { ArrowRight, BellDot } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef } from "react";
import { currentView, useHistory } from "../history/history";
import { useConnection, useSourceState } from "../sessions/data";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { openNextRequest, requestPanel, waitingSessions } from "./navigation";

export function NextRequest({
  compact = false,
  onOpen,
  onEmpty,
}: {
  compact?: boolean;
  onOpen?: () => void;
  onEmpty?: () => void;
}) {
  const view = currentView(useHistory());
  const countId = useId();
  const state = useSourceState();
  const connection = useConnection();
  const sessions = useMemo(() => waitingSessions(state, connection), [state, connection]);
  const current = view.kind === "session" && sessions.some((row) => row.id === view.id);
  const waiting = sessions.length - (current ? 1 : 0);
  const opened = useRef<string | undefined>(undefined);
  const focused = useRef(false);
  useLayoutEffect(() => {
    // Ctrl+B moves this control between the sidebar and title bar.
    return () => {
      if (!focused.current) return;
      queueMicrotask(() => {
        if (document.activeElement === document.body)
          document.querySelector<HTMLElement>("[data-next-request]")?.focus();
      });
    };
  }, []);
  useLayoutEffect(() => {
    if (view.kind === "session" && opened.current === view.id) requestPanel()?.focus();
    else if (!waiting && focused.current && document.activeElement === document.body) onEmpty?.();
    if (!waiting) focused.current = false;
    opened.current = undefined;
  }, [view, waiting, onEmpty]);
  if (!waiting) return null;
  const total = count(waiting);
  const action = current ? "Open the next request in time order" : "Open the oldest request";
  const description = `${view.kind === "session" ? "other " : ""}${waiting === 1 ? "session" : "sessions"} waiting`;
  return (
    <Button
      data-next-request=""
      aria-label="Next request"
      aria-describedby={countId}
      title={`${action} · ${total} ${description}`}
      onFocus={() => (focused.current = true)}
      onBlur={() => (focused.current = false)}
      onClick={() => {
        opened.current = openNextRequest();
        if (opened.current) onOpen?.();
      }}
      className={cx(
        "group flex min-w-0 shrink-0 items-center gap-1.5 rounded-md bg-appr text-small font-medium text-appr-badge-fg transition-colors select-none",
        "hover:bg-appr-badge active:inset-ring active:inset-ring-appr-border",
        compact ? "h-7 px-1.5" : "mx-(--sidebar-inset) mb-1.5 h-(--sidebar-row) px-(--sidebar-pad)",
      )}
    >
      <BellDot
        aria-hidden
        className={cx("shrink-0", compact ? "size-4" : "me-1 size-(--sidebar-icon)")}
      />
      <span className={cx("truncate", compact && "@max-[760px]:hidden")}>Next request</span>
      <span
        id={countId}
        className="ml-auto min-w-4 shrink-0 rounded-full bg-appr-badge px-1.5 text-meta"
      >
        {total} <span className="sr-only">{description}</span>
      </span>
      {!compact && (
        <ArrowRight
          aria-hidden
          className="size-3.5 shrink-0 motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5 motion-safe:group-active:translate-x-0"
        />
      )}
    </Button>
  );
}
