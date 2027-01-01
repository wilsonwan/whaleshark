import { arrangementFor, rememberToolChat } from "../shell";
import { sideChatListFeature, type SideChatSummary } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { hasFeature, useConnection, useSource, type Session } from "../sessions";

export type ChatTab = "side-chat" | `side-chat:${string}`;
export const listTab = "side-chat:list";
export const newChatTab = (): ChatTab => `side-chat:new:${crypto.randomUUID()}`;

export const chatState = {
  working: "Answering",
  done: "Finished",
  stopped: "Stopped",
  interrupted: "Interrupted",
  failed: "Failed",
};

export function useChatList(session: string | undefined, archived = false) {
  const source = useSource();
  const connection = useConnection();
  const online = connection.source === "sample" || connection.live;
  const supported = hasFeature(connection, sideChatListFeature);
  const [result, setResult] = useState<{
    session: string;
    archived: boolean;
    chats?: SideChatSummary[];
    failure?: string;
  }>();
  useEffect(() => {
    if (!session || !supported || !online) return;
    let generation = 0;
    const refresh = () => {
      const call = ++generation;
      void source.listSideChats(session, archived).then((response) => {
        if (call !== generation) return;
        setResult({
          session,
          archived,
          ...(response.ok ? { chats: response.value } : { failure: response.failure.message }),
        });
      });
    };
    const stop = source.watchSideChatList(session, refresh);
    refresh();
    return () => {
      generation++;
      stop();
    };
  }, [source, session, archived, connection, online, supported]);
  const current =
    (supported || !online) && result && result.session === session && result.archived === archived
      ? result
      : undefined;
  return {
    supported: online ? supported : !!current,
    chats: current?.chats,
    failure: current?.failure,
  };
}

const key = (session: Session) => `${session.machine}:${session.id}`;

export function rememberChat(session: Session, tab: ChatTab, id: string, blank: boolean) {
  rememberToolChat(key(session), tab, id, blank);
}

export function boundChat(session: Session, tab: ChatTab) {
  return tab.startsWith("side-chat:id:")
    ? tab.slice("side-chat:id:".length)
    : arrangementFor(key(session)).side?.ids[tab];
}

export function tabForChat(session: Session, id: string): ChatTab {
  const found = Object.entries(arrangementFor(key(session)).side?.ids ?? {}).find(
    ([, chat]) => chat === id,
  );
  return found ? (found[0] as ChatTab) : `side-chat:id:${id}`;
}

export function resumeChat(
  session: Session,
  chats: SideChatSummary[],
  hasDraft: (tab: ChatTab) => boolean,
): ChatTab {
  const { open, side } = arrangementFor(key(session));
  if (side) {
    const { last, blank, ids } = side;
    if (chats.some(({ id }) => ids[last] === id)) return last;
    if (blank && (open.includes(last) || hasDraft(last))) return last;
  }
  if (chats[0]) return tabForChat(session, chats[0].id);
  return side ? newChatTab() : "side-chat";
}
