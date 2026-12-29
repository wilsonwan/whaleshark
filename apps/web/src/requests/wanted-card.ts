import { useSyncExternalStore } from "react";

/** The key of the card of a session's request in the chat of its project. */
export const cardOfRequest = (session: string, request: string) =>
  JSON.stringify(["request", session, request]);

/** The key of the card of what a coordinator asks. */
export const cardOfAsk = (ask: string) => JSON.stringify(["ask", ask]);

/** A card of the chat of a project that the person asked to go to. */
export interface WantedCard {
  /** The key of the project. */
  project: string;
  card: string;
}

let wanted: WantedCard | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const wantedCard = () => wanted;

export function wantCard(next: WantedCard | null) {
  if (next === wanted) return;
  wanted = next;
  for (const listener of listeners) listener();
}

export const useWantedCard = () => useSyncExternalStore(subscribe, wantedCard, wantedCard);

const openByProject = new Map<string, readonly string[]>();

/** The cards that are open in the chat on the page, without those that were put away. */
export function noteOpenCards(project: string, cards: readonly string[]) {
  if (cards.length) openByProject.set(project, cards);
  else openByProject.delete(project);
}

export const openCardsOf = (project: string): readonly string[] => openByProject.get(project) ?? [];

let last: string | null = null;

/** Remembers the card that the focus was in last, until it goes anywhere else in the page. */
export function noteCardFocus(card: string | null) {
  last = card;
}

/** Forgets a card that is not on the page any more. */
export function dropCardFocus(card: string) {
  if (last === card) last = null;
}

/** The card that the focus is in, or was in before the person pressed what leads to the next. */
export function focusedCard(): string | null {
  const active = document.activeElement;
  const within = active?.closest<HTMLElement>("[data-chat-card]")?.dataset.chatCard;
  if (within) return within;
  const isBeside =
    !active || active === document.body || active.closest('[data-next-request], [role="dialog"]');
  return isBeside ? last : null;
}
