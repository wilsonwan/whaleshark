import { MessageSquare } from "lucide-react";
import {
  createContext,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { missionsOf, openThread, type Session, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { type CardSlots, createCardSlots } from "./card-slots";
import type { ChatThreads } from "./chat-threads";
import { suggestedDesk, type SuggestedDesk } from "./start-suggested";
import { type CardPage, namedLater, newerWords, type SuggestedItem } from "./suggested";
import { RowWords, SuggestedRow } from "./SuggestedRow";
import type { Press } from "./SuggestedTask";
import { useSteady } from "./use-steady";

const SlotsContext = createContext<CardSlots | null>(null);
const nothing = () => () => {};

const cardLook =
  "flex w-full max-w-120 min-w-0 flex-col rounded-card border border-line p-1.5 text-ui outline-offset-2 select-none";

function CardHead() {
  return (
    <p className="flex h-7 min-w-0 items-center gap-2 px-2.5 text-small text-muted">
      <MessageSquare aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">Suggested threads</span>
    </p>
  );
}

/** The suggestions where nothing is known of their project. */
function PlainCard({ item }: { item: SuggestedItem }) {
  return (
    <section role="group" aria-label="Suggested threads" className={cardLook}>
      <CardHead />
      <ul className="flex min-w-0 flex-col">
        {item.threads.map(({ id, title, about = "" }) => (
          <li key={id} className="px-2.5 py-1.5">
            <RowWords title={title} line={about} standing="unknown" />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The place of a card with suggestions among the rows of a conversation. */
export function SuggestedPlace({ item }: { item: SuggestedItem }) {
  const slots = useContext(SlotsContext);
  const place = useRef<HTMLDivElement>(null);
  const { id } = item;
  useLayoutEffect(() => {
    if (!slots || !place.current) return;
    slots.enter(id, place.current);
    slots.noteMove(id);
    return () => slots.leave(id);
  }, [slots, id]);
  return slots ? <div ref={place} className="min-w-0" /> : <PlainCard item={item} />;
}

/** Notes when the card gets another height by itself, and not by what the person did in it. */
function useOwnHeight(card: RefObject<HTMLElement | null>, noteMove: () => void) {
  const height = useRef(0);
  const noteOwn = useCallback(() => {
    height.current = card.current?.getBoundingClientRect().height ?? 0;
  }, [card]);
  useLayoutEffect(() => {
    noteOwn();
    if (!card.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const before = height.current;
      noteOwn();
      if (Math.abs(height.current - before) >= 1) noteMove();
    });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [card, noteOwn, noteMove]);
  return noteOwn;
}

/** The button for all, whose place stays when it goes, so that nothing on the screen moves. */
function StartAll({
  desk,
  item,
  page,
  press,
  onGone,
}: {
  desk: SuggestedDesk;
  item: SuggestedItem;
  page: CardPage;
  press: Press;
  /** Called when the button went away and had the focus. */
  onGone: () => void;
}) {
  const { ready, failure, isOff } = useSteady(desk.subscribe, () => {
    const { isAway, isPaused, isReadOnly } = desk.limits();
    return {
      ready: isReadOnly ? "" : desk.ready(page, item).join(" "),
      failure: desk.cardFailure(item.id),
      isOff: isAway || isPaused,
    };
  });
  const keep = useKeepInPlace();
  const threads = ready ? ready.split(" ") : [];
  const isShown = threads.length > 1;
  const [wasShown, setWasShown] = useState(isShown);
  if (isShown && !wasShown) setWasShown(true);
  const hasFocus = useRef(false);
  useLayoutEffect(() => {
    if (isShown || !hasFocus.current) return;
    hasFocus.current = false;
    onGone();
  }, [isShown, onGone]);
  if (!wasShown) return null;
  return (
    <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 pt-1 pr-1 pl-2.5">
      {failure && threads.length > 0 && (
        <p data-card-failure="" className="min-w-0 flex-1 text-small text-error wrap-anywhere">
          <Revealed text={failure} controls />
        </p>
      )}
      {isShown && (
        <Button
          size="small"
          disabled={isOff}
          focusableWhenDisabled
          onFocus={() => {
            hasFocus.current = true;
          }}
          onBlur={() => {
            hasFocus.current = false;
          }}
          onClick={press(() => keep(() => desk.startAll(item.id, threads)))}
        >
          Start {threads.length} threads
        </Button>
      )}
    </div>
  );
}

/** What the coordinator suggested in one go. A press on a row starts that thread. */
const SuggestedCard = memo(function SuggestedCard({
  desk,
  item,
  later,
  hasNewer,
  isRecord,
  slots,
  open,
}: {
  desk: SuggestedDesk;
  item: SuggestedItem;
  /** The ids of the threads that a later card names as well, with spaces between them. */
  later: string;
  hasNewer: boolean;
  isRecord: boolean;
  slots: CardSlots;
  open: (thread: string) => void;
}) {
  const card = useRef<HTMLElement>(null);
  const page = useMemo<CardPage>(
    () => ({ item, namedLater: new Set(later.split(" ")), hasNewer }),
    [item, later, hasNewer],
  );
  const { shown, newer, isPaused, isReadOnly } = useSteady(desk.subscribe, () => {
    const standings = item.threads.map(({ id }) => desk.standing(page, id));
    const { isPaused, isReadOnly } = desk.limits();
    return {
      shown: item.threads
        .flatMap(({ id }, index) => (standings[index] === "elsewhere" ? [] : [id]))
        .join(" "),
      newer: newerWords(standings),
      isPaused,
      isReadOnly: isReadOnly || isRecord,
    };
  });
  const noteOwn = useOwnHeight(
    card,
    useCallback(() => slots.noteMove(item.id), [slots, item.id]),
  );
  const press = useCallback<Press>(
    (act) =>
      ({ detail }) => {
        const isPointer = detail > 0;
        if (isPointer && !slots.settled(item.id)) return;
        act();
        // The page has the change once React is done with this event.
        queueMicrotask(noteOwn);
      },
    [slots, item.id, noteOwn],
  );
  const focusFirst = useCallback(() => {
    const first = card.current?.querySelector<HTMLElement>("li button") ?? card.current;
    first?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      ref={card}
      role="group"
      aria-label="Suggested threads"
      tabIndex={-1}
      data-suggested-card={item.id}
      className={cardLook}
    >
      <CardHead />
      {shown && (
        <ul className="flex min-w-0 flex-col">
          {shown.split(" ").map((thread) => (
            <SuggestedRow
              key={thread}
              desk={desk}
              item={item}
              thread={thread}
              page={page}
              isRecord={isRecord}
              press={press}
              onGrow={noteOwn}
              open={open}
            />
          ))}
        </ul>
      )}
      {newer && <p className="px-2.5 py-1 text-small text-muted">{newer}</p>}
      {isPaused && !isReadOnly && (
        <p className="px-2.5 py-1 text-small text-muted">This project is paused.</p>
      )}
      {!isRecord && (
        <StartAll desk={desk} item={item} page={page} press={press} onGone={focusFirst} />
      )}
    </section>
  );
});

/** The project that a conversation outside of its chat tells of, as far as the computer knows it. */
function useMissionOf(machine: string, items: readonly SuggestedItem[], chat: ChatThreads | null) {
  const store = missionsOf(useSource(), machine);
  const read = () => {
    if (chat) return chat.mission;
    const threads = store?.snapshot().threads;
    for (const { id } of items.flatMap((item) => item.threads)) {
      const mission = threads?.get(id)?.mission;
      if (mission !== undefined) return mission;
    }
    return undefined;
  };
  return useSyncExternalStore(store?.subscribe ?? nothing, read, read);
}

/** Draws the cards with suggestions of a conversation, each in its place among the rows. */
export function SuggestedCards({
  chat,
  session: { machine },
  items,
  hasNewer,
  children,
}: {
  /** Null outside of the chat of a project, where the cards are only to read. */
  chat: ChatThreads | null;
  session: Pick<Session, "machine">;
  /** The items that are loaded, in their order. */
  items: readonly { kind: string }[];
  /** Whether there are messages after them that are not loaded. */
  hasNewer: boolean;
  children: ReactNode;
}) {
  const source = useSource();
  const [slots] = useState(createCardSlots);
  const cards = useMemo(() => items.filter(isSuggested), [items]);
  const later = useMemo(() => namedLater(cards), [cards]);
  const mission = useMissionOf(machine, cards, chat);
  const desk = cards.length ? suggestedDesk(source, machine, mission ?? "") : undefined;
  const open = useCallback(
    (thread: string) => {
      if (mission !== undefined) openThread(machine, mission, thread);
    },
    [machine, mission],
  );
  return (
    <SlotsContext.Provider value={desk ? slots : null}>
      {children}
      {desk &&
        cards.map((item) =>
          createPortal(
            <SuggestedCard
              desk={desk}
              item={item}
              later={[...later.get(item.id)!].join(" ")}
              hasNewer={hasNewer}
              isRecord={!chat}
              slots={slots}
              open={open}
            />,
            slots.host(item.id),
            item.id,
          ),
        )}
    </SlotsContext.Provider>
  );
}

const isSuggested = (item: {
  kind: string;
  act?: unknown;
}): item is SuggestedItem & { kind: string } => item.kind === "threads" && item.act === "suggested";

/** Says once what came of a press on a card with suggestions. */
export function SuggestedNews({ chat: { source, machine, mission } }: { chat: ChatThreads }) {
  const desk = suggestedDesk(source, machine, mission);
  const read = () => desk?.said() ?? null;
  const said = useSyncExternalStore(desk?.subscribe ?? nothing, read, read);
  const [first] = useState(said);
  return (
    <div aria-live="polite" className="sr-only">
      {said && said !== first && <p key={said.key}>{said.text}</p>}
    </div>
  );
}
