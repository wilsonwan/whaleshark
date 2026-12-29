import type { SessionPoint } from "@whaleshark/protocol";
import { createContext, useEffect, useMemo, useState } from "react";
import { composerOf, editSent, focusComposer, sessionDraft } from "../composer";
import {
  moving,
  connectionId,
  useConnection,
  useFolderArchived,
  useSource,
  type Session,
} from "../sessions";
import { copyFrom, goBack, useGoing, type Message } from "./store";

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
  const { id, state, agent } = session;
  const archived = session.archivedAt !== null || moving(session);
  const folderArchived = useFolderArchived(session.project);
  const { reconcile } = useGoing(source, id);
  const back = session.wentBack !== undefined;
  const needsPoints = newest !== undefined || back || !!reconcile;
  const request = useMemo(
    () => ({ source, connection, id, state, agent, archived, back, newest, switchId, needsPoints }),
    [source, connection, id, state, agent, archived, back, newest, switchId, needsPoints],
  );
  const [held, setHeld] = useState<{
    request: typeof request;
    points: ReadonlyMap<string, SessionPoint>;
  }>();
  useEffect(() => {
    const { source, connection, id, needsPoints } = request;
    if (connection === null || !needsPoints) return;
    let over = false;
    void source.sessionPoints(id).then((reply) => {
      if (over || !reply.ok) return;
      const points = new Map(reply.value.map((point) => [point.item, point]));
      setHeld({ request, points });
    });
    return () => {
      over = true;
    };
  }, [request]);
  useEffect(() => {
    if (held?.request === request) reconcile?.(back, [...held.points.keys()]);
  }, [held, request, back, reconcile]);
  const points =
    newest !== undefined &&
    held?.request.source === source &&
    held.request.id === id &&
    held.request.switchId === switchId
      ? held.points
      : none;
  return useMemo<MessageActions | null>(
    () =>
      points.size === 0 || archived || connection === null
        ? null
        : {
            points: folderArchived
              ? new Map(
                  [...points].map(([key, point]) => [key, { ...point, copy: false }] as const),
                )
              : points,
            edit(message) {
              const field = composerOf(id);
              const draft = sessionDraft(source, id);
              if (!field || field.readOnly || field.disabled || draft.read().taking) return;
              editSent(draft, message.id, message);
              focusComposer(id, "end");
            },
            goBack(message) {
              const files =
                points.get(message.id)?.goBack === "files"
                  ? undefined
                  : ({ keepFiles: true } as const);
              void goBack(source, id, message, [...points.keys()], files);
            },
            copy: (item) => void copyFrom(source, id, item),
          },
    [points, archived, folderArchived, connection, source, id],
  );
}
