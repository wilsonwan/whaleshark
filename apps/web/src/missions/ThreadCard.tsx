import type { RefObject } from "react";
import { Button } from "../ui/Button";
import { useHoverCard } from "../ui/hover-card";
import { HoverCard, HoverFact } from "../ui/HoverCard";
import { Revealed } from "../ui/Revealed";
import { type ChatThreads, ChatThreadsContext, openerOf, useThread } from "./chat-threads";
import { ThreadSign } from "./ThreadSign";
import { threadWords } from "./threads";

function CardContent({ id, chat, close }: { id: string; chat: ChatThreads; close: () => void }) {
  const thread = useThread(id);
  if (!thread) return null;
  const { title, line } = thread;
  const open = openerOf(chat, thread, thread);
  return (
    <>
      <HoverFact icon={<ThreadSign {...thread} size="size-3.5" isTold />}>
        {threadWords(thread)}
      </HoverFact>
      <span className="line-clamp-3 text-ui font-semibold wrap-anywhere">
        <bdi>
          <Revealed text={title} controls />
        </bdi>
      </span>
      {line && (
        <span className="line-clamp-3 text-muted wrap-anywhere">
          <bdi>
            <Revealed text={line} controls />
          </bdi>
        </span>
      )}
      <Button
        size="small"
        tabIndex={-1}
        className="mt-1 self-start"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          close();
          open?.();
        }}
      >
        Open thread
      </Button>
    </>
  );
}

/** The card of the thread whose line or link in the chat the pointer or the focus rests on. */
export function ThreadCard({
  chat,
  list,
}: {
  chat: ChatThreads;
  /** What scrolls the chat. */
  list: RefObject<HTMLElement | null>;
}) {
  const { shown, stay, leave, close } = useHoverCard(list);
  return (
    shown && (
      <HoverCard shown={shown} onStay={stay} onLeave={leave} place="below">
        <ChatThreadsContext.Provider value={chat}>
          <CardContent id={shown.id} chat={chat} close={close} />
        </ChatThreadsContext.Provider>
      </HoverCard>
    )
  );
}
