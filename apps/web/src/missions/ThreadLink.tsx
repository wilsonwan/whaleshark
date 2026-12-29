import { useContext, type ReactNode } from "react";
import { ChatThreadsContext, openerOf, useThread } from "./chat-threads";
import { Bubble } from "./ThreadLine";
import { ThreadSign } from "./ThreadSign";
import { cardWords, type Thread } from "./threads";

const hasNews = ({ state, failed }: Thread) =>
  failed || state === "waiting" || state === "resolved";

/** Words of the coordinator that lead to a thread of its project, or plain words without that. */
export function ThreadLink({ id, children }: { id: string; children: ReactNode }) {
  const chat = useContext(ChatThreadsContext);
  const thread = useThread(id);
  if (!thread) return children;
  return (
    <button
      type="button"
      data-card={id}
      aria-description={cardWords(thread)}
      onClick={openerOf(chat, thread, thread)}
      className="inline cursor-pointer text-left text-accent underline decoration-accent/40 underline-offset-2 select-text wrap-anywhere hover:decoration-accent"
    >
      <span className="mr-1 inline-block align-[-0.15em]">
        {hasNews(thread) ? <ThreadSign {...thread} size="size-[1em]" isTold /> : <Bubble />}
      </span>
      {children}
    </button>
  );
}
