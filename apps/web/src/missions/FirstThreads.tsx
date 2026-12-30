import { useContext, useSyncExternalStore } from "react";
import { missionsOf } from "../sessions";
import { ChatThreadsContext, type ChatThreads } from "./chat-threads";

/** Whether the project had no thread before `since`, a time in milliseconds since the epoch. */
function areFirst({ board, source, machine, mission }: ChatThreads, since: number) {
  if (!board.isRead()) return false;
  if (missionsOf(source, machine)?.known(mission)?.mission.archivedAt != null) return false;
  const begun = board.threads().filter(({ session, on }) => session !== null || on !== null);
  return (
    begun.length > 0 &&
    begun.every(({ state, created }) => state !== "archived" && created >= since)
  );
}

const nothing = () => () => {};

/** Says once to a person who is new to projects that they need not wait for the threads. */
export function FirstThreads({ since }: { since: number }) {
  const chat = useContext(ChatThreadsContext);
  const read = () => chat !== null && areFirst(chat, since);
  const isShown = useSyncExternalStore(chat?.board.subscribe ?? nothing, read, read);
  return (
    isShown && (
      <p className="py-1 text-small text-muted select-none">
        Threads work on their own. You can go on writing here.
      </p>
    )
  );
}
