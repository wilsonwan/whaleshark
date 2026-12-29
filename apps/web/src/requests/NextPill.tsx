import { Button } from "@base-ui/react/button";
import { ArrowRight } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { machineOf, sessionDraft } from "../composer";
import {
  sameEntries,
  type Session,
  type SessionSource,
  useConnection,
  useFromSource,
  useSource,
} from "../sessions";
import { count } from "../ui/count";
import { answeredAt } from "./answered";
import { openNextRequest, requestCard, waitingSessions } from "./navigation";

const nobody: readonly Session[] = [];

/** What the person can see now. It comes from `notifications`, which uses this folder itself. */
export interface Sight {
  isSessionVisible: (key: string) => boolean;
  isRequestVisible: (key: string, request: string) => boolean;
  onSessionVisible: (listener: () => void) => () => void;
}

/** Whether what the session asks is in sight: in its conversation, or on a card. */
function isInSight(sight: Sight, source: SessionSource, { machine, id, request }: Session) {
  const key = source.forMachine ? id : `${machine}/${id}`;
  return sight.isSessionVisible(key) || (!!request && sight.isRequestVisible(key, request.id));
}

/**
 * Offers the next session that waits out of sight, once the person has answered what `session`
 * asked.
 */
export function NextPill({ session, sight }: { session: Session; sight: Sight }) {
  const source = useSource();
  const connection = useConnection();
  const place = JSON.stringify([source.routeKey, machineOf(connection), session.id]);
  const answered =
    useSyncExternalStore(answeredAt.subscribe, () => answeredAt.has(place)) &&
    session.state !== "needs-you";
  const waiting = useFromSource(
    (state) =>
      answered
        ? waitingSessions(source, state, connection).filter((row) => row.id !== session.id)
        : nobody,
    sameEntries,
  );
  useSyncExternalStore(sight.onSessionVisible, () =>
    waiting.map((row) => Number(isInSight(sight, source, row))).join(""),
  );
  const hidden = waiting.filter((row) => !isInSight(sight, source, row)).map(({ id }) => id);
  const others = hidden.length;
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
            const opened = openNextRequest(hidden);
            if (opened) queueMicrotask(() => requestCard(opened)?.focus());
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
