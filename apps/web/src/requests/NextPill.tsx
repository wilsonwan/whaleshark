import { Button } from "@base-ui/react/button";
import { ArrowRight } from "lucide-react";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { machineOf, sessionDraft } from "../composer";
import { useConnection, useSource, useSourceState, type Session } from "../sessions";
import { count } from "../ui/count";
import { answeredAt } from "./answered";
import { openNextRequest, requestCard, waitingSessions } from "./navigation";

/** Offers the next session that waits, once the person has answered what `session` asked. */
export function NextPill({ session }: { session: Session }) {
  const source = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const place = JSON.stringify([source.routeKey, machineOf(connection), session.id]);
  const answered =
    useSyncExternalStore(answeredAt.subscribe, answeredAt.read) === place &&
    session.state !== "needs-you";
  const others = useMemo(
    () =>
      answered
        ? waitingSessions(state, connection).filter((row) => row.id !== session.id).length
        : 0,
    [answered, state, connection, session.id],
  );
  useEffect(() => answeredAt.enter(place), [place]);
  useEffect(() => {
    if (!answered) return;
    if (others === 0) return answeredAt.forget(place);
    const draft = sessionDraft(source, session.id);
    const { text } = draft.read();
    return draft.subscribe(() => {
      if (draft.read().text !== text) answeredAt.forget(place);
    });
  }, [answered, others, place, source, session.id]);
  return (
    <div role="status" className="flex shrink-0 justify-center">
      {others > 0 && (
        <Button
          onClick={() => {
            if (openNextRequest()) queueMicrotask(() => requestCard()?.focus());
          }}
          className="mb-2 flex min-h-7 items-center gap-1.5 rounded-full bg-appr-badge px-3 text-small font-medium text-appr-badge-fg inset-ring-appr-border transition-colors select-none hover:inset-ring active:inset-ring"
        >
          {count(others)} more {others === 1 ? "needs" : "need"} you · Next
          <ArrowRight aria-hidden className="size-4 shrink-0" />
        </Button>
      )}
    </div>
  );
}
