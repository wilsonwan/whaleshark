import { useEffect, useLayoutEffect, useState } from "react";
import { arrivedAs, fullText, useUnsent, type Shown } from "../composer";
import { Markdown } from "../markdown";
import { ready, useConnection } from "../sessions";
import { SentFiles } from "../pictures";
import type { TimelineItem } from "./model";

/** A server that answers sooner shows the message itself, which then comes in once. */
const showAfterMs = 150;

function useLate(messages: readonly Shown[]) {
  const [now, setNow] = useState(() => Date.now());
  const next = Math.min(...messages.map(({ at }) => at + showAfterMs).filter((due) => due > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    // A timer may come a moment before its time by the clock, and nothing would set another.
    const timer = setTimeout(
      () => setNow(Math.max(next, Date.now())),
      Math.max(0, next - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [next]);
  return messages.filter(({ at }) => at + showAfterMs <= now);
}

function inConversation(message: Shown, items: readonly TimelineItem[]) {
  return items.some(
    (item) => item.kind === "user" && arrivedAs(message, { ...item, at: item.time }),
  );
}

/** The messages on their way to the agent that the conversation does not have yet. */
export function useSendingMessages(
  session: string,
  machine: string,
  items: readonly TimelineItem[],
) {
  const { unsent, messages } = useUnsent(session, machine);
  useLayoutEffect(() => {
    if (messages.length) unsent.retire((message) => inConversation(message, items));
  }, [unsent, messages, items]);
  const away = messages.filter(
    (message) =>
      (message.state === "tried" || message.state === "sent") &&
      message.delivery !== "queue" &&
      !inConversation(message, items),
  );
  return useLate(away);
}

export function SendingMessages({ messages }: { messages: readonly Shown[] }) {
  const online = ready(useConnection());
  return messages.map((message) => (
    <article
      key={message.key}
      aria-label={message.state === "sent" ? "You" : "You, not sent yet"}
      className="flex flex-col items-end gap-1"
    >
      <div className="max-w-[85%] min-w-0 rounded-card rounded-br-mark bg-user-msg px-3.5 py-2.5">
        <Markdown text={fullText(message)} breaks />
        {message.files.length > 0 && <SentFiles item={message.key} files={message.files} />}
      </div>
      {message.state !== "sent" && (
        <p role="status" className="text-meta text-muted">
          {online ? "Sending…" : "Not sent yet"}
        </p>
      )}
    </article>
  ));
}
