import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { settleTime } from "../requests";

interface Lost {
  host: HTMLElement;
  element: HTMLElement;
  caret: [number, number] | null;
}

const hasCaret = (element: Element): element is HTMLInputElement | HTMLTextAreaElement =>
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement && element.selectionStart !== null);

/**
 * Holds what each card draws outside the rows of the chat, so that a card that gets another place
 * keeps what the person did in it.
 */
export function createCardSlots() {
  const hosts = new Map<string, HTMLElement>();
  const movedAt = new Map<string, number>();
  let lost: Lost | null = null;
  return {
    host(card: string): HTMLElement {
      let host = hosts.get(card);
      if (!host) {
        host = document.createElement("div");
        host.className = "min-w-0";
        hosts.set(card, host);
      }
      return host;
    },
    /** Puts the card into its place in the page. */
    enter(card: string, place: HTMLElement) {
      const host = this.host(card);
      place.append(host);
      if (lost?.host !== host) return;
      const { element, caret } = lost;
      lost = null;
      if (!host.contains(element)) return;
      element.focus({ preventScroll: true });
      if (caret && hasCaret(element)) element.setSelectionRange(...caret);
    },
    /** Remembers the focus of a card whose place goes away. */
    leave(card: string) {
      const host = this.host(card);
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || !host.contains(element)) return;
      const caret: Lost["caret"] = hasCaret(element)
        ? [element.selectionStart!, element.selectionEnd!]
        : null;
      lost = { host, element, caret };
    },
    /** Says that a card moved on the screen, or came there. */
    noteMove(card: string) {
      movedAt.set(card, performance.now());
    },
    /** Whether a card stood still for long enough that a press on it is meant for it. */
    settled: (card: string) =>
      performance.now() - (movedAt.get(card) ?? performance.now()) >= settleTime,
    forget(card: string) {
      hosts.delete(card);
      movedAt.delete(card);
    },
  };
}
export type CardSlots = ReturnType<typeof createCardSlots>;

export const CardSlotsContext = createContext<CardSlots | null>(null);

/** The place of a card among the rows of the chat. */
export function CardSlot({ card }: { card: string }) {
  const slots = useContext(CardSlotsContext);
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!slots || !place.current) return;
    slots.enter(card, place.current);
    return () => slots.leave(card);
  }, [slots, card]);
  return <div ref={place} data-card-slot={card} className="min-w-0" />;
}
