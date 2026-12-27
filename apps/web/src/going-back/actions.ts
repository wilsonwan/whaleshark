import type { SessionPoint } from "@whaleshark/protocol";
import { createContext, useEffect, useMemo, useState } from "react";
import { composerOf, editSent, focusComposer, sessionDraft } from "../composer";
import {
  moving,
  connectionId,
  useConnection,
  useSource,
  type Session,
  type SessionSource,
} from "../sessions";
import { copyFrom, goBack, type Message } from "./store";

export interface MessageActions {
  points: ReadonlyMap<string, SessionPoint>;
  edit: (message: Message) => void;
  goBack: (message: Message) => void;
  copy: (item: string) => void;
}

/** What can be done from the messages of the open conversation. Null while nothing can. */
export const MessageActionsContext = createContext<MessageActions | null>(null);

const none: ReadonlyMap<string, SessionPoint> = new Map();

/** `newest` is the person's newest message, which tells when there may be more to go back to. */
export function useMessageActions(
  session: Session,
  newest: string | undefined,
  switchId: string | undefined,
) {
  const source = useSource();
  const connection = connectionId(useConnection());
  const [held, setHeld] = useState<{
    source: SessionSource;
    session: string;
    switchId: string | undefined;
    points: ReadonlyMap<string, SessionPoint>;
  }>();
  const { id, state, agent } = session;
  const archived = session.archivedAt !== null || moving(session);
  const back = session.wentBack !== undefined;
  useEffect(() => {
    if (connection === null || newest === undefined) return;
    let over = false;
    void source.sessionPoints(id).then((reply) => {
      if (over || !reply.ok) return;
      const points = new Map(reply.value.map((point) => [point.item, point]));
      setHeld({ source, session: id, switchId, points });
    });
    return () => {
      over = true;
    };
  }, [source, connection, id, state, agent, archived, back, newest, switchId]);
  const points =
    newest !== undefined &&
    held?.source === source &&
    held.session === id &&
    held.switchId === switchId
      ? held.points
      : none;
  return useMemo<MessageActions | null>(
    () =>
      points.size === 0 || archived || connection === null
        ? null
        : {
            points,
            edit(message) {
              const field = composerOf(id);
              const draft = sessionDraft(source, id);
              if (!field || field.readOnly || field.disabled || draft.read().taking) return;
              editSent(draft, message.id, message);
              focusComposer(id, "end");
            },
            goBack: (message) => void goBack(source, id, message, [...points.keys()]),
            copy: (item) => void copyFrom(source, id, item),
          },
    [points, archived, connection, source, id],
  );
}
