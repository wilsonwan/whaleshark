import { createContext, useContext, useState, useEffect, type ReactNode } from "react";
import type { EventData } from "@whaleshark/protocol";
import type { TimelineItem, TimelinePage } from "../timeline";
import { useSource } from "./data";
import { quickReplyWords } from "./quick-reply-pieces";
import { QuickReplyText } from "./QuickReplyText";

type Reply = EventData<"quickReplies.changed">;
export const RunningTools = createContext<readonly TimelineItem[]>([]);
const Replies = createContext<ReadonlyMap<string, Reply>>(new Map());

export function QuickReplies({ session, children }: { session: string; children: ReactNode }) {
  const source = useSource();
  const [tools, setTools] = useState<readonly TimelineItem[]>([]);
  const [state, set] = useState({ replies: new Map<string, Reply>(), announcement: "" });
  useEffect(() => {
    const running = new Map<string, TimelineItem>();
    const load = ({ items }: TimelinePage) => {
      running.clear();
      for (const item of items)
        if (item.kind === "tool" && item.status === "running") running.set(item.id, item);
      setTools([...running.values()]);
    };
    return source.subscribeTimeline(session, {
      item(item) {
        if (item.kind !== "tool") return;
        if (item.status === "running") running.set(item.id, item);
        else if (!running.delete(item.id)) return;
        setTools([...running.values()]);
      },
      held: load,
      reload: load,
      quickReply(reply) {
        set((previous) => {
          const replies = new Map(previous.replies);
          const before = replies.get(reply.message);
          if (reply.text) replies.set(reply.message, reply);
          else replies.delete(reply.message);
          const announcement =
            before && !before.complete && reply.complete && reply.text
              ? "Quick reply. " + quickReplyWords(reply)
              : reply.complete
                ? previous.announcement
                : "";
          return { replies, announcement };
        });
      },
    });
  }, [source, session]);
  return (
    <Replies.Provider value={state.replies}>
      <RunningTools.Provider value={tools}>{children}</RunningTools.Provider>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {state.announcement}
      </div>
    </Replies.Provider>
  );
}

export function QuickReply({
  message,
  fallback = null,
}: {
  message: string;
  fallback?: ReactNode;
}) {
  const reply = useContext(Replies).get(message);
  if (!reply) return fallback;
  return (
    <p
      className="max-w-[85%] select-text text-small text-muted whitespace-pre-wrap wrap-anywhere [&_svg]:size-[1em]"
      aria-live="off"
    >
      <span className="font-medium">Quick reply</span>
      {" · "}
      <QuickReplyText reply={reply} />
    </p>
  );
}
