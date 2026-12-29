import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type CardPlace, chatCards, type ChatThreads, createCardSlots } from "../missions";
import { type CardRow, placeCards, type PlacedRow } from "./card-places";
import { rowBelow } from "./rows-on-page";
import { endsTurn } from "./thread-notes";
import type { TimelineRow } from "./work";

interface Placed {
  after: string | null;
  isOpen: boolean;
}

interface Seen {
  top: number;
  height: number;
}

const nothing = () => () => {};
const none: readonly CardPlace[] = [];
const noPlaces = () => none;
const isCard = (row: PlacedRow): row is CardRow => row.kind === "card";

const isSame = (a: CardRow, b: CardRow) =>
  a.card === b.card &&
  a.after === b.after &&
  a.isNamed === b.isNamed &&
  a.told === b.told &&
  a.isAtAnswer === b.isAtAnswer;

const isAtEnd = (rows: readonly PlacedRow[], index: number) =>
  rows.slice(index + 1).every((row) => row.kind === "entry" && endsTurn(row.item));

const distanceBelow = (host: HTMLElement, view: HTMLElement) =>
  host.getBoundingClientRect().top - view.getBoundingClientRect().top;

/**
 * Follows where the cards stand on the screen: which one the reader keeps in place, and since when
 * each stands still.
 */
function createCardPlaces() {
  const slots = createCardSlots();
  let placed: ReadonlyMap<string, Placed> = new Map();
  let seen: ReadonlyMap<string, Seen> = new Map();
  /** The cards that stand after another row since they were measured. */
  let moved = new Set<string>();
  /** Those of them that went below an answer. */
  let left = new Set<string>();
  /** The card that is the first row in view. */
  let first: { key: string; isCut: boolean } | null = null;
  let added: string | null = null;

  function put(rows: readonly PlacedRow[]) {
    const before = placed;
    const next = new Map<string, Placed>();
    let hasShrunk = false;
    rows.forEach((row, index) => {
      if (!isCard(row)) return;
      const { after, card } = row;
      next.set(card.key, { after, isOpen: card.isOpen });
      const was = before.get(card.key);
      if (!was) {
        slots.noteMove(card.key);
        if (index === rows.length - 1) added = card.key;
      } else if (was.after !== after) {
        moved.add(card.key);
        if (row.isAtAnswer) left.add(card.key);
        else left.delete(card.key);
        if (row.isAtAnswer && isAtEnd(rows, index)) added = card.key;
        if (after?.startsWith("entry:")) slots.noteMove(card.key);
      }
    });
    for (const [key, { isOpen }] of before) {
      if (isOpen && !next.get(key)?.isOpen) hasShrunk = true;
      if (!next.has(key)) slots.forget(key);
    }
    if (hasShrunk) for (const key of next.keys()) slots.noteMove(key);
    placed = next;
  }

  /** Notes where the cards are. `scrolled` is how far the person scrolled since the last time. */
  function measure(view: HTMLElement, column: HTMLElement | null, scrolled: number) {
    first = null;
    if (!placed.size) return;
    const next = new Map<string, Seen>();
    const { top: viewTop } = view.getBoundingClientRect();
    let shrunk = false;
    const firstRow = rowBelow(column, viewTop);
    for (const key of placed.keys()) {
      const host = slots.host(key);
      const box = host.getBoundingClientRect();
      const top = box.top - viewTop;
      const was = seen.get(key);
      if (was && Math.abs(top - (was.top - scrolled)) >= 1) slots.noteMove(key);
      if (was && was.height - box.height >= 1) shrunk = true;
      next.set(key, { top, height: box.height });
      if (firstRow?.contains(host)) first = { key, isCut: top < 0 };
    }
    if (shrunk) for (const key of placed.keys()) slots.noteMove(key);
    seen = next;
    moved = new Set();
    left = new Set();
  }

  /**
   * How far a card is from where it was that is to stay there while what is around it changes, or
   * null when the messages stay instead. `scrolled` is how far the person scrolled meanwhile, and
   * `isPressed` says that they changed something themselves.
   */
  function drift(view: HTMLElement, scrolled: number, isPressed: boolean) {
    const key = held(view, isPressed);
    return key === null
      ? null
      : distanceBelow(slots.host(key), view) - seen.get(key)!.top + scrolled;
  }

  function held(view: HTMLElement, isPressed: boolean) {
    const isOnScreen = (key: string) => {
      const was = seen.get(key);
      return !!was && was.height > 0 && was.top < view.clientHeight && was.top + was.height > 0;
    };
    const candidates = [...moved].filter(
      (key) => placed.has(key) && !left.has(key) && isOnScreen(key),
    );
    const focused = candidates.find((key) => slots.host(key).contains(document.activeElement));
    const key = focused ?? candidates[0];
    if (key !== undefined) return key;
    if (!first || !placed.has(first.key) || left.has(first.key)) return null;
    return isPressed || !first.isCut ? first.key : null;
  }

  return {
    slots,
    put,
    measure,
    drift,
    hasFocus: (card: string) => slots.host(card).contains(document.activeElement),
    /** The card that just came to the end, when it is higher than the view. */
    takeTall(view: HTMLElement) {
      const host = added === null ? null : slots.host(added);
      added = null;
      return host && host.getBoundingClientRect().height > view.clientHeight ? host : null;
    },
  };
}

interface Loaded {
  isLoaded: boolean;
  hasOlder: boolean;
  hasNewer: boolean;
  isActive: boolean;
}

/** Puts what waits for the person among the rows, when they are those of the chat of a project. */
export function useCards(
  threads: ChatThreads | null,
  session: string,
  rows: readonly TimelineRow[],
  { isLoaded, hasOlder, hasNewer, isActive }: Loaded,
) {
  const store = useMemo(() => threads && chatCards(threads, session), [threads, session]);
  const read = store?.places ?? noPlaces;
  const places = useSyncExternalStore(store?.subscribe ?? nothing, read, read);
  const [cards] = useState(createCardPlaces);
  const held = useRef<readonly CardRow[]>([]);
  const all = useMemo(() => {
    if (!isLoaded || !places.length) return rows;
    const before = new Map(held.current.map((row) => [row.card.key, row]));
    const writtenIn = new Map([...before].filter(([key]) => cards.hasFocus(key)));
    return placeCards(rows, places, { hasOlder, hasNewer, isActive }, writtenIn).map((row) => {
      const was = isCard(row) && before.get(row.card.key);
      return was && isSame(was, row) ? was : row;
    });
  }, [rows, places, isLoaded, hasOlder, hasNewer, isActive, cards]);
  const placed = useMemo(() => all.filter(isCard), [all]);
  useLayoutEffect(() => {
    held.current = placed;
    cards.put(all);
  }, [cards, all, placed]);
  useEffect(() => store?.remember(placed), [store, placed]);
  return { store, rows: all, placed, cards };
}
