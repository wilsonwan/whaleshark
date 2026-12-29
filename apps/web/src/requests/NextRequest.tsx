import { Button } from "@base-ui/react/button";
import { ArrowRight, BellDot } from "lucide-react";
import { useId, useLayoutEffect, useMemo, useRef } from "react";
import { currentView, useHistory } from "../history/history";
import { useConnection, useSource, useSourceState } from "../sessions";
import { count } from "../ui/count";
import { IconButton } from "../ui/IconButton";
import { openNextRequest, requestCard, waitingSessions } from "./navigation";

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
  const source = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const sessions = useMemo(
    () => waitingSessions(source, state, connection),
    [source, state, connection],
  );
  const current = view.kind === "session" && sessions.some((row) => row.id === view.id);
  const waiting = sessions.length - (current ? 1 : 0);
  const opened = useRef<string | null | undefined>(undefined);
  const focused = useRef(false);
  const emptied = useRef(onEmpty);
  useLayoutEffect(() => {
    emptied.current = onEmpty;
  });
  useLayoutEffect(() => {
    // Ctrl+B moves this control between the sidebar and title bar.
    return () => {
      if (!focused.current) return;
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        const other = document.querySelector<HTMLElement>("[data-next-request]");
        if (other) other.focus();
        else emptied.current?.();
      });
    };
  }, []);
  useLayoutEffect(() => {
    if (view.kind === "session" && opened.current === view.id)
      requestCard(view.id)?.focus({ focusVisible: true });
    else if (!waiting && focused.current && document.activeElement === document.body) onEmpty?.();
    if (!waiting) focused.current = false;
    opened.current = undefined;
  }, [view, waiting, onEmpty]);
  if (!waiting) return null;
  const total = count(waiting);
  const action = current ? "Open the next request in time order" : "Open the oldest request";
  const description = `${view.kind === "session" ? "other " : ""}${waiting === 1 ? "session" : "sessions"} waiting`;
  const props = {
    "data-next-request": "",
    "aria-describedby": countId,
    onFocus: () => {
      focused.current = true;
    },
    onBlur: () => {
      focused.current = false;
    },
    onClick: () => {
      opened.current = openNextRequest();
      if (opened.current !== undefined) onOpen?.();
    },
  };
  const words = `${action} · ${total} ${description}`;
  if (!compact)
    return (
      <>
        <IconButton label="Next request" tooltip={words} icon={<ArrowRight />} {...props} />
        <span id={countId} className="sr-only">
          {total} {description}
        </span>
      </>
    );
  return (
    <Button
      {...props}
      aria-label="Next request"
      title={words}
      className="flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-row bg-appr-badge px-1.5 text-small font-medium text-appr-badge-fg inset-ring-appr-border transition-colors select-none hover:inset-ring active:inset-ring"
    >
      <BellDot aria-hidden className="size-4 shrink-0" />
      <span className="truncate @max-[760px]:hidden">Next request</span>
      <span id={countId} className="ml-auto min-w-4 shrink-0 rounded-full px-1.5 text-meta">
        {total} <span className="sr-only">{description}</span>
      </span>
    </Button>
  );
}
