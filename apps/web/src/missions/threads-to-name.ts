import { useMemo } from "react";
import type { NamedByTitle, ThreadsToName } from "../composer";
import type { Session } from "../sessions";
import { useChatThreads } from "./chat-threads";
import type { ThreadBoard } from "./thread-board";
import { type Thread, threadWords } from "./threads";

const tells = ({ state }: Thread) =>
  state === "waiting" || state === "working" || state === "resolved";

function toName({ threads, subscribe }: ThreadBoard): ThreadsToName {
  let from: readonly Thread[] = [];
  let known: readonly NamedByTitle[] = [];
  return {
    threads() {
      const now = threads();
      if (now !== from) {
        from = now;
        known = now.map((thread) => ({
          id: thread.id,
          title: thread.title,
          active: thread.active,
          standing: tells(thread) ? threadWords(thread) : "",
          isOffered: thread.session !== null && thread.state !== "archived",
        }));
      }
      return known;
    },
    subscribe,
  };
}

/** The threads that a message in the session can name, when it is the chat of a project. */
export function useThreadsToName(session: Session): ThreadsToName | undefined {
  const board = useChatThreads(session)?.board;
  return useMemo(() => board && toName(board), [board]);
}
