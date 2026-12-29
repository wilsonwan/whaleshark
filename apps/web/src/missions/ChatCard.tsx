import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { focusComposer } from "../composer";
import { plainText } from "../git";
import { useVisibleRequest } from "../notifications";
import {
  dropCardFocus,
  type InChat,
  markChoice,
  noteCardFocus,
  RequestCard,
  type RequestDetails,
  requestGist,
  requestTitle,
  useWantedCard,
  wantCard,
  wantedCard,
} from "../requests";
import {
  missionsOf,
  openThread,
  projectKey,
  ready,
  rowSentence,
  SourceProvider,
  useConnection,
  useFromSource,
  useSource,
} from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { focusOnceShown } from "../ui/focus-once-shown";
import { useScrollRoot } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { openById } from "./act";
import { AnsweredCard } from "./AnsweredCard";
import { AskCard } from "./AskCard";
import type { CardSlots } from "./card-slots";
import {
  type AskCardFacts,
  type CardState,
  type ChatCard,
  type ChatCards,
  isFolderCard,
  type RequestCardFacts,
} from "./chat-cards";
import type { ChatThreads } from "./chat-threads";
import { useThread } from "./chat-threads";
import { Bubble, lineButton, LineRow, ThreadButton } from "./ThreadLine";
import { ThreadSign } from "./ThreadSign";

export interface CardPlaceFacts {
  threads: ChatThreads;
  /** The session of the chat. */
  chat: string;
  cards: ChatCards;
  slots: CardSlots;
  /** Whether the person can see the chat. */
  visible: boolean;
}

interface CardProps extends CardPlaceFacts {
  card: ChatCard;
  /** Whether the row above names the thread already. */
  isNamed: boolean;
}

const nothing = () => () => {};

function SessionHead({ title, open }: { title: string; open: () => void }) {
  return (
    <LineRow>
      <button type="button" onClick={open} className={lineButton}>
        <Bubble />
        <span className="min-w-0 truncate">
          <bdi>
            <Revealed text={title} controls />
          </bdi>
        </span>
        <ThreadSign state="waiting" failed={false} looks={false} size="size-3.5" isTold />
      </button>
    </LineRow>
  );
}

const asksAs: Record<string, string> = {
  question: "Question from",
  approval: "Permission for",
  trust: "Trust question from",
  secret: "Secret for",
};

/** What the card is, for whom sees neither its place nor its colours. */
export function nameOf(card: ChatCard, thread: string | undefined) {
  if (isFolderCard(card)) return `Folder for the thread ${plainText(card.ask.folder.title)}`;
  if (card.about === "ask") return "The coordinator asks";
  const words = asksAs[card.asking?.request.kind ?? "question"] ?? "Request from";
  const title = plainText(thread ?? card.asking?.title ?? "");
  return thread !== undefined
    ? `${words} the thread ${title}`
    : title
      ? `${words} ${title}`
      : words;
}

/** The beginning of what is asked, as far as it is known. */
function gistOf(card: ChatCard, details: RequestDetails | undefined): string {
  if (card.about === "ask") return card.ask.text;
  if (details?.kind === "question") return details.questions[0].text;
  if (details)
    return [requestTitle(details, card.asking?.agentName ?? "The agent"), requestGist(details)]
      .filter(Boolean)
      .join(" ");
  return card.asking ? rowSentence(card.asking).text : "";
}

/** Keeps the focus with the card while it changes, and gives it to the message box when it goes. */
export function useCardFocus(
  root: RefObject<HTMLElement | null>,
  {
    key,
    state,
    chat,
    isThere,
  }: { key: string; state: CardState; chat: string; isThere: () => boolean },
) {
  const hadFocus = useRef(false);
  const shown = useRef(state);
  useLayoutEffect(() => {
    if (shown.current === state) return;
    shown.current = state;
    const active = document.activeElement;
    const isElsewhere = active && active !== document.body && !root.current?.contains(active);
    if (!hadFocus.current || isElsewhere) return;
    if (state === "answered") root.current?.querySelector("button")?.focus({ preventScroll: true });
    else if (state !== "open") focusComposer(chat);
  }, [root, state, chat]);
  const end = useRef(() => {});
  useLayoutEffect(() => {
    end.current = () => {
      const active = document.activeElement;
      const isLost = !active || active === document.body || !!root.current?.contains(active);
      if (hadFocus.current && isLost && !isThere()) focusComposer(chat);
    };
  });
  useLayoutEffect(
    () => () => {
      end.current();
      dropCardFocus(key);
    },
    [key],
  );
  return {
    onFocus: () => {
      hadFocus.current = true;
      noteCardFocus(key);
    },
    onBlur: (event: React.FocusEvent<HTMLElement>) => {
      const next = event.relatedTarget;
      if (next === null && !event.target.isConnected) return;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      hadFocus.current = next === null && event.currentTarget.contains(document.activeElement);
      if (next instanceof Element && !next.closest('[data-next-request], [role="dialog"]'))
        noteCardFocus(null);
    },
  };
}

/** How much of a card has to be in view for a person to read of it, in pixels. */
const readable = 24;

/** Whether a part of the element that can be read is in view. */
function useInView(element: RefObject<HTMLElement | null>, isWatched: boolean) {
  const scroller = useScrollRoot();
  const [isInView, setInView] = useState(false);
  useLayoutEffect(() => {
    if (!isWatched || !element.current) return setInView(false);
    if (typeof IntersectionObserver === "undefined") return setInView(true);
    const observer = new IntersectionObserver(
      (entries) => setInView(entries.at(-1)?.isIntersecting ?? false),
      { root: scroller, rootMargin: `-${readable}px 0px` },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element, scroller, isWatched]);
  return isInView && isWatched;
}

function OpenButton({
  threads: { machine, mission },
  thread,
  session,
}: {
  threads: ChatThreads;
  thread: string | null;
  session: string | null;
}) {
  const source = useSource();
  const open =
    thread !== null
      ? () => openThread(machine, mission, thread)
      : session !== null && (() => openById(source, session));
  return (
    open && (
      <Button variant="quiet" size="small" onClick={open}>
        {thread !== null ? "Open thread" : "Open session"}
      </Button>
    )
  );
}

function OpenRequest({
  card,
  place: { cards, slots },
  details,
  beside,
  keys,
}: {
  card: RequestCardFacts;
  place: CardPlaceFacts;
  details: RequestDetails | undefined;
  beside: ReactNode;
  keys: InChat["keys"];
}) {
  const { key } = card.place;
  const settled = useCallback(() => slots.settled(key), [slots, key]);
  const onRead = useCallback(
    (read: RequestDetails) => void cards.details.set(key, read),
    [cards, key],
  );
  const session = card.asking!;
  return (
    <RequestCard
      session={session}
      request={session.request}
      {...(details && { known: details })}
      chat={{ settled, onRead, beside, keys }}
    />
  );
}

function OpenAsk({
  card: { ask, place },
  facts: { threads, cards, slots },
  beside,
}: {
  card: AskCardFacts;
  facts: CardPlaceFacts;
  beside: ReactNode;
}) {
  const { source, machine, mission } = threads;
  const store = missionsOf(source, machine)!;
  const whole = (id: string) => (source.forMachine ? `${machine}/${id}` : id);
  const session = useFromSource((state) =>
    ask.session === null ? undefined : state?.sessions.find(({ id }) => id === whole(ask.session!)),
  );
  const part = store.known(mission)?.parts.find(({ id }) => id === ask.part);
  const look = ask.session ?? part?.session;
  const isOff = useSyncExternalStore(
    store.subscribe,
    () => store.snapshot().connection === undefined,
  );
  return (
    <AskCard
      ask={ask}
      cards={cards}
      store={store}
      mission={mission}
      isOff={isOff}
      settled={() => slots.settled(place.key)}
      session={session}
      look={look ? whole(look) : undefined}
      beside={beside}
    />
  );
}

export function AwayCard({
  text,
  isWide = false,
  open,
}: {
  text: string;
  isWide?: boolean;
  open: () => void;
}) {
  return (
    <button
      type="button"
      onClick={open}
      className={cx(
        lineButton,
        "mx-0 w-full bg-fill px-3 text-small text-muted",
        !isWide && "max-w-140",
      )}
    >
      <span className="shrink-0 font-medium">Later</span>
      <span className="min-w-0 truncate">
        <Revealed text={text} controls />
      </span>
    </button>
  );
}

function CardBody({ card, isNamed, ...facts }: CardProps) {
  const { threads, chat, cards, visible } = facts;
  const { place, state } = card;
  const root = useRef<HTMLElement>(null);
  const keys = useRef<InChat["keys"]["current"]>(null);
  const thread = useThread(place.thread ?? "");
  const connection = useConnection();
  const store = missionsOf(threads.source, threads.machine);
  const isOffline = useSyncExternalStore(
    store?.subscribe ?? nothing,
    () => store?.snapshot().connection === undefined,
  );
  const focus = useCardFocus(root, {
    key: place.key,
    state,
    chat,
    isThere: () => cards.cards().some((one) => one.place.key === place.key),
  });
  const isRequest = card.about === "request";
  const isInView = useInView(root, visible && state === "open");
  const session = isRequest ? card.session : "";
  useVisibleRequest(
    threads.source.forMachine || !isRequest ? session : `${card.machine}/${session}`,
    isRequest ? card.id : "",
    isRequest && isInView,
  );
  const details = cards.details.get(place.key);
  const title =
    place.thread === null
      ? undefined
      : (thread?.title ??
        store?.threadTitle(place.thread) ??
        (isRequest ? card.asking?.title : ""));
  const name = nameOf(card, title);
  const note = useMemo(
    () =>
      place.thread === null
        ? null
        : {
            act: "asks",
            thread: { id: place.thread, session: null, title: title ?? "" },
            seq: 0,
          },
    [place.thread, title],
  );
  const setAway = (isAway: boolean) => cards.setAway(place.key, isAway);
  const askSession = card.about === "ask" ? card.ask.session : null;
  const open = (
    <OpenButton
      threads={threads}
      thread={place.thread}
      session={
        isRequest
          ? card.session
          : askSession &&
            (threads.source.forMachine ? `${threads.machine}/${askSession}` : askSession)
      }
    />
  );
  const isAway = isRequest ? !ready(connection) : isOffline;
  const beside = (
    <>
      {open}
      <Button
        variant="quiet"
        size="small"
        disabled={isAway || state === "leaving"}
        onClick={() => setAway(true)}
      >
        Later
      </Button>
    </>
  );
  const isOpen = state === "open" || state === "leaving";
  const hasHead = isOpen && !isNamed && (!!note || isRequest);
  const asker = isRequest && card.asker;
  return (
    <section
      ref={root}
      role="group"
      aria-label={name}
      tabIndex={-1}
      data-chat-card={place.key}
      data-card-state={state}
      inert={state === "leaving"}
      {...focus}
      onClick={({ currentTarget, target }) => {
        if (!isOpen || !currentTarget.contains(target as Node)) return;
        // Some browsers give a button that is pressed no focus.
        const active = document.activeElement;
        if (!active || active === document.body) currentTarget.focus({ preventScroll: true });
      }}
      onKeyDown={(event) => {
        if (state !== "open" || !event.currentTarget.contains(event.target as Node)) return;
        keys.current?.(event);
        markChoice(event, event.currentTarget);
      }}
      className={cx(
        "group/card flex min-w-0 flex-col outline-none select-none transition-opacity duration-150",
        !hasHead && "pt-1.5",
        state === "leaving" && "opacity-0",
      )}
    >
      {hasHead && note && (
        <LineRow>
          <ThreadButton note={note} />
        </LineRow>
      )}
      {hasHead && isRequest && !note && (
        <SessionHead
          title={card.asking!.title}
          open={() => openById(threads.source, card.session)}
        />
      )}
      {isOpen && asker && (
        <p className="pb-1 pl-5.5 text-small text-muted wrap-anywhere">
          Asked by <Revealed text={asker} controls />
        </p>
      )}
      {state === "away" ? (
        <AwayCard
          text={gistOf(card, details)}
          open={() => {
            setAway(false);
            root.current?.focus({ preventScroll: true });
          }}
        />
      ) : !isRequest ? (
        <OpenAsk card={card} facts={facts} beside={beside} />
      ) : state === "answered" ? (
        <AnsweredCard
          name={name}
          question={details?.kind === "question" ? details.questions[0].text : undefined}
          item={card.answered}
          session={card.session}
          onRead={() => cards.readAnswer(place.key)}
          open={open}
        />
      ) : (
        <OpenRequest card={card} place={facts} details={details} beside={beside} keys={keys} />
      )}
    </section>
  );
}

const InSlot = memo(function InSlot(props: CardProps) {
  const { card, threads, slots } = props;
  const { source, machine } = threads;
  const computer = card.about === "request" ? card.machine : machine;
  return createPortal(
    <SourceProvider source={source.forMachine?.(computer) ?? source}>
      <CardBody {...props} />
    </SourceProvider>,
    slots.host(card.place.key),
  );
});

/** Where the cards stand that are on the page, by their keys, and whether they are named there. */
export type PlacedCards = readonly { card: { key: string }; isNamed: boolean }[];

/** Leads to the card that the person asked for, and gives it the focus. */
function useWanted(
  { threads, cards, slots, visible }: CardPlaceFacts,
  placed: PlacedCards,
  target: ChatCard | undefined,
  reveal: (card: string) => boolean,
) {
  const wanted = useWantedCard();
  const project = projectKey({ machine: threads.machine, id: threads.mission });
  const mine = wanted?.project === project ? wanted : null;
  const isPlaced = placed.some(({ card }) => card.key === mine?.card);
  const state = target?.state;
  const isElsewhere = target !== undefined && isFolderCard(target);
  const show = useRef(reveal);
  useLayoutEffect(() => {
    show.current = reveal;
  });
  useEffect(() => {
    if (!mine || !visible || isElsewhere) return;
    const { card } = mine;
    const finish = () => {
      if (wantedCard() === mine) wantCard(null);
    };
    if (state === undefined) {
      if (threads.board.isRead()) finish();
      return;
    }
    if (state === "away") return cards.setAway(card, false);
    if (!isPlaced) return void show.current(card);
    return focusOnceShown(
      () =>
        show.current(card)
          ? (slots.host(card).querySelector<HTMLElement>("[data-chat-card]") ?? undefined)
          : undefined,
      () => wantedCard() === mine,
      finish,
      { focusVisible: true },
    );
  }, [mine, visible, isElsewhere, isPlaced, state, threads, cards, slots]);
  useEffect(
    () => () => {
      if (wantedCard()?.project === project) wantCard(null);
    },
    [project],
  );
}

/** Draws the cards of the chat of a project, each in its place among the rows. */
export function ChatCardsView({
  placed,
  reveal,
  ...facts
}: CardPlaceFacts & {
  placed: PlacedCards;
  /** Scrolls to a card. Returns whether it is on the page. */
  reveal: (card: string) => boolean;
}) {
  const { cards } = facts;
  const all = useSyncExternalStore(cards.subscribe, cards.cards, cards.cards);
  const byKey = useMemo(() => new Map(all.map((card) => [card.place.key, card])), [all]);
  const wanted = useWantedCard();
  useWanted(facts, placed, wanted ? byKey.get(wanted.card) : undefined, reveal);
  return placed.map(({ card: { key }, isNamed }) => {
    const card = byKey.get(key);
    return card && <InSlot key={key} card={card} isNamed={isNamed} {...facts} />;
  });
}

/** Says once that something new waits, also when its card is not on the screen. */
export function NewCards({ cards, threads }: Pick<CardPlaceFacts, "cards" | "threads">) {
  const all = useSyncExternalStore(cards.subscribe, cards.cards, cards.cards);
  const { board } = threads;
  const isRead = useSyncExternalStore(board.subscribe, board.isRead, board.isRead);
  const known = useRef<ReadonlySet<string> | null>(null);
  const [said, setSaid] = useState<{ key: string; text: string }[]>([]);
  useEffect(() => {
    const before = known.current;
    if (!before && !isRead) return;
    const open = all.filter(({ state }) => state === "open");
    known.current = new Set([...(before ?? []), ...all.map(({ place }) => place.key)]);
    if (!before) return;
    const fresh = open.filter(({ place }) => !before.has(place.key));
    if (!fresh.length) return;
    setSaid(
      fresh.map((card) => ({
        key: card.place.key,
        text: nameOf(
          card,
          card.place.thread === null
            ? undefined
            : (board.thread(card.place.thread)?.title ??
                (card.about === "request" ? card.asking?.title : "")),
        ),
      })),
    );
  }, [all, board, isRead]);
  return (
    <div aria-live="polite" className="sr-only">
      {said.map(({ key, text }) => (
        <p key={key}>{text}</p>
      ))}
    </div>
  );
}
