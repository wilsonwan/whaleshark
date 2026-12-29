import { createContext, useLayoutEffect } from "react";
import { currentView, getHistory, samePage, subscribeHistory, workingView } from "../history";
import { isTaken } from "./one-place";

interface Conversation {
  session: string;
  visible: boolean;
  coordinates: boolean;
}

const drawn = new Set<Conversation>();
/** The sessions whose conversations were used since the view was opened, the latest last. */
let used: readonly string[] = [];
let shown = workingView(getHistory());
let current: string | null = null;
const listeners = new Set<() => void>();

function currentInProject() {
  const visible = [...drawn].filter((conversation) => conversation.visible);
  const latest = used.findLast((id) => visible.some(({ session }) => session === id));
  return latest ?? visible.find((one) => one.coordinates || isTaken(one.session))?.session;
}

/** The session of the conversation that a command acts on, also while the source does not list it. */
export function currentConversationId(): string | null {
  const view = currentView(getHistory());
  if (view.kind === "session") return view.id;
  return (view.kind === "mission" && currentInProject()) || null;
}

function changed() {
  const next = currentConversationId();
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

subscribeHistory(() => {
  const view = workingView(getHistory());
  if (!samePage(shown, view)) used = [];
  shown = view;
  changed();
});

export function subscribeCurrentConversation(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Notes that the person moved the focus into a conversation, or pressed in it. */
export function noteConversationUsed(session: string) {
  if (used.at(-1) === session) return;
  used = [...used.filter((id) => id !== session), session];
  changed();
}

/** What scrolls the messages of a session, while its conversation is drawn. */
export const conversationOf = (session: string) =>
  document.querySelector<HTMLElement>(
    `[data-conversation="${CSS.escape(session)}"] [aria-label="Conversation"]`,
  );

export const isConversationDrawn = (session: string) =>
  [...drawn].some((conversation) => conversation.session === session);

/** Whether the conversation of a session is on the page as the chat with a coordinator. */
export const isCoordinatorChat = (session: string) =>
  [...drawn].some((conversation) => conversation.session === session && conversation.coordinates);

export function useDrawnConversation({ session, visible, coordinates }: Conversation) {
  useLayoutEffect(() => {
    const conversation = { session, visible, coordinates };
    drawn.add(conversation);
    changed();
    return () => {
      drawn.delete(conversation);
      changed();
    };
  }, [session, visible, coordinates]);
}

/** The session of the conversation that something is drawn in. Null outside every conversation. */
export const ConversationSession = createContext<string | null>(null);
