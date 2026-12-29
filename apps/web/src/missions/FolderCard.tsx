import { Folder } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useMachineName, localMachine } from "../machines";
import { chatCardFocus, settleTime, useWantedCard, wantCard, wantedCard } from "../requests";
import { missionsOf, openThread, projectKey, type Session } from "../sessions";
import { useAnswerLock } from "../ui/AnswerLock";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/classes";
import { focusOnceShown } from "../ui/focus-once-shown";
import { RadioGroup } from "../ui/RadioGroup";
import { Revealed } from "../ui/Revealed";
import { useCall } from "./act";
import { AwayCard, nameOf, useCardFocus } from "./ChatCard";
import { chatCards, type ChatCards, type FolderCardFacts, isFolderCard } from "./chat-cards";
import { type ChatThreads, useChatThreads } from "./chat-threads";
import { Failure } from "./rows";
import { Bubble } from "./ThreadLine";

const nothing = () => () => {};

/** The folder that a coordinator asks for, above the message box of its chat. */
export function FolderAsks({ session, visible }: { session: Session; visible: boolean }) {
  const threads = useChatThreads(session);
  return threads && <Asks threads={threads} chat={session.id} visible={visible} />;
}

interface AsksProps {
  threads: ChatThreads;
  chat: string;
  visible: boolean;
}

/** Shows the ask that waits longest, or the one that the person was led to. */
function Asks({ threads, chat, visible }: AsksProps) {
  const cards = useMemo(() => chatCards(threads, chat), [threads, chat]);
  const all = useSyncExternalStore(cards.subscribe, cards.cards, cards.cards);
  const waiting = all
    .filter(isFolderCard)
    .filter(({ state }) => state === "open" || state === "away")
    .sort(
      (a, b) => Number(a.state === "away") - Number(b.state === "away") || a.place.at - b.place.at,
    );
  const [led, setLed] = useState<string>();
  const root = useRef<HTMLElement>(null);
  const wanted = useWantedCard();
  const project = projectKey({ machine: threads.machine, id: threads.mission });
  const lead =
    wanted?.project === project && visible
      ? waiting.find(({ place }) => place.key === wanted.card)
      : undefined;
  const leadKey = lead?.place.key;
  const isLeadAway = lead?.state === "away";
  useEffect(() => {
    if (leadKey === undefined) return;
    setLed(leadKey);
    if (isLeadAway) return cards.setAway(leadKey, false);
    return focusOnceShown(
      () => (root.current?.dataset.chatCard === leadKey ? root.current : undefined),
      () => wantedCard()?.card === leadKey,
      () => {
        if (wantedCard()?.card === leadKey) wantCard(null);
      },
    );
  }, [leadKey, isLeadAway, cards]);
  const index = Math.max(
    0,
    waiting.findIndex(({ place }) => place.key === led),
  );
  const card = waiting[index];
  return (
    card && (
      <FolderCard
        key={card.place.key}
        rootRef={root}
        threads={threads}
        chat={chat}
        cards={cards}
        card={card}
        count={waiting.length > 1 ? `${index + 1} of ${waiting.length}` : undefined}
        setAway={(isAway) => {
          setLed(undefined);
          cards.setAway(card.place.key, isAway);
        }}
      />
    )
  );
}

/** Tells whether the lower edge of an element, where its buttons are, stood still for long enough. */
function useSettled(root: React.RefObject<HTMLElement | null>, state: string) {
  const movedAt = useRef(0);
  useLayoutEffect(() => {
    movedAt.current = performance.now();
    const element = root.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let edge = element.getBoundingClientRect().bottom;
    const look = () => {
      const { bottom } = element.getBoundingClientRect();
      if (Math.abs(bottom - edge) < 1) return;
      edge = bottom;
      movedAt.current = performance.now();
    };
    const observer = new ResizeObserver(look);
    observer.observe(element);
    const column = element.closest("[data-column]");
    if (column) observer.observe(column);
    window.addEventListener("resize", look);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", look);
    };
  }, [root, state]);
  return useCallback(() => performance.now() - movedAt.current >= settleTime, []);
}

const means =
  "It may read and change files there and run commands, as far as its permissions allow. Only this thread gets the folder.";
const stays = "Its permissions stay the same, so it may still ask.";

function Path({ path }: { path: string }) {
  return (
    <span className="font-code text-code wrap-anywhere">
      <Revealed text={path} controls />
    </span>
  );
}

function FolderCard({
  rootRef: root,
  threads: { source, machine, mission },
  chat,
  cards,
  card,
  count,
  setAway,
}: {
  rootRef: React.RefObject<HTMLElement | null>;
  threads: ChatThreads;
  chat: string;
  cards: ChatCards;
  card: FolderCardFacts;
  count: string | undefined;
  setAway: (isAway: boolean) => void;
}) {
  const { ask, place, state } = card;
  const { title, starts, places, worktree: proposed } = ask.folder;
  const id = useId();
  const store = missionsOf(source, machine);
  const isOff = useSyncExternalStore(
    store?.subscribe ?? nothing,
    () => store?.snapshot().connection === undefined,
  );
  const { busy, failure, call } = useCall(store);
  const [chosen, setChosen] = useState<string | null>(null);
  const [worktree, setWorktree] = useState(proposed);
  const [isAnswered, setAnswered] = useState(false);
  const name = useMachineName(machine);
  const settled = useSettled(root, state);
  const focus = useCardFocus(root, {
    key: place.key,
    state,
    chat,
    isThere: () =>
      cards.cards().some((one) => one.place.key === place.key && one.state !== "leaving"),
  });
  const only = places.length === 1 ? places[0] : undefined;
  const folder = only ?? places.find(({ path }) => path === chosen);
  const isLocked = useAnswerLock() !== null;
  const cannot = isOff || busy || isAnswered || isLocked;
  const { part } = ask;

  async function answer(path: string | null) {
    if (cannot || !settled()) return;
    const isChoice = path !== null && starts && folder?.git;
    const taken = await call("missions.answer", {
      id: mission,
      ask: ask.id,
      folder: { path, ...(isChoice && { worktree }) },
    });
    if (taken) setAnswered(true);
  }

  const bubble = (
    <>
      <Bubble />
      <span className="min-w-0 flex-1 truncate">
        <bdi>
          <Revealed text={title} controls />
        </bdi>
      </span>
      {count && <span className="shrink-0">{count}</span>}
    </>
  );
  const band =
    "flex min-h-8.5 w-full shrink-0 items-center gap-2 rounded-t-card border-b border-line px-4 text-left text-small text-muted";
  return (
    <section
      ref={root}
      role="group"
      aria-label={nameOf(card, undefined)}
      tabIndex={-1}
      data-chat-card={place.key}
      data-card-state={state}
      data-folder-card={state === "open" ? "" : undefined}
      {...focus}
      onClick={({ currentTarget }) => {
        // Some browsers give a button that is pressed no focus.
        const active = document.activeElement;
        if (!active || active === document.body) currentTarget.focus({ preventScroll: true });
      }}
      className="group/card flex min-w-0 flex-col pb-2 outline-none"
    >
      {state === "away" ? (
        <AwayCard
          isWide
          text={`Folder for “${title}”`}
          open={() => {
            setAway(false);
            root.current?.focus({ preventScroll: true });
          }}
        />
      ) : (
        <div
          className={cx(
            "flex max-h-[max(38cqh,--spacing(44))] min-w-0 flex-col rounded-card border border-appr-border bg-fill text-ui",
            chatCardFocus,
          )}
        >
          {!starts && part ? (
            <button
              type="button"
              title="Open the thread"
              className={cx(band, "hover:text-primary")}
              onClick={() => openThread(machine, mission, part)}
            >
              {bubble}
            </button>
          ) : (
            <div className={band}>{bubble}</div>
          )}
          <div className="flex min-h-0 min-w-0 flex-col gap-2 overflow-y-auto px-4 py-2.5">
            <p id={`${id}-title`} className="flex min-w-0 items-start gap-2.5 font-medium">
              <Folder
                aria-hidden
                className="mt-0.5 size-4 shrink-0 stroke-[1.75] text-appr-badge-fg"
              />
              {starts
                ? "Let this thread work in a folder?"
                : "Let this thread work in one more folder?"}
            </p>
            {machine !== localMachine && name && (
              <p className="text-small text-muted">
                On <Revealed text={name} controls />
              </p>
            )}
            {only ? (
              <p>
                <Path path={only.path} />
              </p>
            ) : (
              <RadioGroup
                aria-label="Which folder"
                options={places.map(({ path }) => ({
                  value: path,
                  label: <Path path={path} />,
                  description: null,
                }))}
                value={chosen}
                onValueChange={setChosen}
                disabled={cannot}
              />
            )}
            <p className="text-small text-muted">{starts ? means : `${means} ${stays}`}</p>
            {starts && folder?.git && (
              <Checkbox
                label="In a worktree of its own"
                className="self-start"
                checked={worktree}
                onCheckedChange={setWorktree}
                disabled={cannot}
              />
            )}
          </div>
          <div className="flex shrink-0 flex-col gap-1 px-2 pb-2">
            <div className="px-2">
              <Failure>{failure}</Failure>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
              <Button
                variant="quiet"
                disabled={cannot}
                focusableWhenDisabled
                aria-describedby={`${id}-title`}
                onClick={() => void answer(null)}
              >
                No
              </Button>
              <div className="flex min-w-0 items-center gap-1">
                <Button variant="quiet" disabled={isOff} onClick={() => setAway(true)}>
                  Later
                </Button>
                <Button
                  variant="primary"
                  disabled={cannot || !folder}
                  focusableWhenDisabled
                  aria-describedby={folder ? `${id}-title` : `${id}-why`}
                  onClick={() => folder && void answer(folder.path)}
                >
                  Allow once
                </Button>
                {!folder && (
                  <span id={`${id}-why`} hidden>
                    Choose a folder first.
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
