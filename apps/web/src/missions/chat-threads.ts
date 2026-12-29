import type { ThreadMention } from "@whaleshark/protocol";
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { currentView, getHistory, subscribeHistory } from "../history";
import { areThreadsShown, subscribeLayout, subscribeProjectPanes } from "../layout";
import { openThread, projectKey, type Session, type SessionSource, useSource } from "../sessions";
import { openById } from "./act";
import { threadBoard, type ThreadBoard } from "./thread-board";
import type { Thread } from "./threads";

/** What the chat with a coordinator knows of the threads of its project. */
export interface ChatThreads {
  board: ThreadBoard;
  machine: string;
  mission: string;
  source: SessionSource;
}

/** Null in every conversation that is not the chat of a project. */
export const ChatThreadsContext = createContext<ChatThreads | null>(null);

/** The threads that the conversation of a session tells about, when it is the chat of a project. */
export function useChatThreads({ machine, mission, parent }: Session): ChatThreads | null {
  const source = useSource();
  const id = mission && mission.part === undefined && parent == null ? mission.id : null;
  return useMemo(
    () =>
      id === null
        ? null
        : { board: threadBoard(source, machine, id), machine, mission: id, source },
    [source, machine, id],
  );
}

const nothing = () => () => {};

/** A thread as it is now. Null when the project does not have it, undefined while that is not known. */
export function useThread(id: string): Thread | null | undefined {
  const board = useContext(ChatThreadsContext)?.board;
  const read = () => board?.thread(id);
  return useSyncExternalStore(board?.subscribe ?? nothing, read, read);
}

function subscribePane(listener: () => void) {
  const stops = [subscribeHistory, subscribeProjectPanes, subscribeLayout].map((start) =>
    start(listener),
  );
  return () => {
    for (const stop of stops) stop();
  };
}

/** Whether the thread is the one that stands beside the chat now. */
export function useIsOpen(id: string): boolean {
  const chat = useContext(ChatThreadsContext);
  const read = () => {
    const view = currentView(getHistory());
    return (
      chat !== null &&
      view.kind === "mission" &&
      view.thread === id &&
      view.id === chat.mission &&
      view.machine === chat.machine &&
      areThreadsShown(projectKey(view))
    );
  };
  return useSyncExternalStore(subscribePane, read, read);
}

/** What a press on a thread does, or undefined when nothing is left to open. */
export function openerOf(
  chat: ChatThreads | null,
  { id, session }: Pick<ThreadMention, "id" | "session">,
  thread: Thread | null | undefined,
): (() => void) | undefined {
  if (!chat) return undefined;
  const { machine, mission, source } = chat;
  if (thread !== null) return () => openThread(machine, mission, id);
  if (session === null) return undefined;
  return () => openById(source, source.forMachine ? `${machine}/${session}` : session);
}
