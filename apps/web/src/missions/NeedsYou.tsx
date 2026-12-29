import type { MissionAsk } from "@whaleshark/protocol";
import { useMemo, useState, useSyncExternalStore } from "react";
import { proofKinds, ProofReview } from "../proofs";
import { RequestCard } from "../requests";
import { SourceProvider, useMinuteClock, useSource, type Session } from "../sessions";
import { LockedLine, useAnswerLock } from "../ui/AnswerLock";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { openById, useCall } from "./act";
import { PauseLock } from "./PauseLock";
import { Failure, ItemRow, RowGroup } from "./rows";
import type { MissionDetail, Missions } from "../sessions";
import { chatCards } from "./chat-cards";
import { threadBoard } from "./thread-board";
import type { ThreadState } from "./threads";
import { useShownWork, waits, type useSessionsOf, type WaitingSession } from "./use";
import { lasting } from "./words";

interface NeedsYouProps {
  store: Missions;
  detail: MissionDetail;
  sessions: ReturnType<typeof useSessionsOf>;
  /** What waits in sessions on other computers that belong to the project. */
  away: readonly WaitingSession[];
  disabled: boolean;
  /** Shows the chat and goes to a card there, or to what the coordinator itself asks. */
  toChat: (card: string | null) => void;
}

const hasNoRow: ReadonlySet<ThreadState> = new Set(["suggested", "resolved", "archived"]);

function waitText(at: number, now: number) {
  const text = lasting(now - at);
  return text === "just now" ? text : `waiting ${text}`;
}

/** What waits in the chat and has no row in the list of the threads. */
function WaitingInChat({
  machine,
  mission,
  chat,
  toChat,
}: Pick<NeedsYouProps, "toChat"> & { machine: string; mission: string; chat: Session }) {
  const source = useSource();
  const now = useMinuteClock();
  const board = threadBoard(source, machine, mission);
  const store = useMemo(
    () => chatCards({ board, machine, mission, source }, chat.id),
    [board, machine, mission, source, chat.id],
  );
  const cards = useSyncExternalStore(store.subscribe, store.cards, store.cards);
  const threads = useSyncExternalStore(board.subscribe, board.threads, board.threads);
  const listed = new Set(
    threads.filter(({ state }) => !hasNoRow.has(state)).map(({ id }) => id as string | null),
  );
  const lines = cards.flatMap((card) => {
    const { key, at, thread } = card.place;
    if ((card.state !== "open" && card.state !== "away") || listed.has(thread)) return [];
    const title = card.about === "ask" ? card.ask.text : card.asking!.title;
    return [{ key, at, title, card: key }];
  });
  const own = waits(chat) ? chat.request : null;
  if (!own && !lines.length) return null;
  return (
    <RowGroup title="Needs you">
      {own && (
        <ItemRow
          tone="asks"
          title="The coordinator asks for something"
          detail={waitText(own.at, now)}
          onOpen={() => toChat(null)}
        />
      )}
      {lines.map(({ key, at, card, title }) => (
        <ItemRow
          key={key}
          tone="asks"
          title={title}
          detail={waitText(at, now)}
          onOpen={() => toChat(card)}
        />
      ))}
    </RowGroup>
  );
}

/**
 * What waits for the person in a project beside its list of threads. The chat has a card for all
 * that waits, so only what has no row in the list has a line here, which leads to the chat. While
 * there is no chat, everything can be answered here.
 */
export function NeedsYou({ toChat, ...props }: NeedsYouProps) {
  const { sessions, detail } = props;
  const { id, session, archivedAt } = detail.mission;
  const chat = sessions.get(session);
  if (!chat)
    return (
      <PauseLock machine={sessions.machine} mission={id}>
        <AnswerHere {...props} />
      </PauseLock>
    );
  if (archivedAt !== null) return null;
  return <WaitingInChat machine={sessions.machine} mission={id} chat={chat} toChat={toChat} />;
}

function AnswerHere({ store, detail, sessions, away, disabled }: Omit<NeedsYouProps, "toChat">) {
  const source = useSource();
  const now = useMinuteClock();
  const { mission, parts, asks } = detail;
  const asking = [
    ...sessions.all.filter(waits).filter((session) => session.mission?.id === mission.id),
    ...away,
  ];
  const partOf = (id: string | null | undefined) => parts.find((part) => part.id === id);
  const open = (id: string | null) =>
    id === null ? undefined : () => openById(source, sessions.whole(id));
  if (!asking.length && !asks.length) return null;
  return (
    <RowGroup title="Needs you">
      {asking.map((session) => (
        <li key={session.id} className="min-w-0 py-1">
          <SourceProvider source={source.forMachine?.(session.machine) ?? source}>
            <RequestCard
              session={session}
              request={session.request}
              row={{
                detail: (
                  <button
                    type="button"
                    className="text-left hover:text-primary hover:underline"
                    onClick={() => openById(source, session.id)}
                  >
                    {partOf(session.mission?.part)?.title ?? session.title} ·{" "}
                    {waitText(session.request.at, now)}
                  </button>
                ),
              }}
            />
          </SourceProvider>
        </li>
      ))}
      {asks.map((ask) => (
        <Ask
          key={ask.id}
          ask={ask}
          store={store}
          mission={mission.id}
          disabled={disabled}
          detail={[partOf(ask.part)?.title, waitText(ask.at, now)].filter(Boolean).join(" · ")}
          session={sessions.get(ask.session)}
          look={open(
            ask.session ?? (ask.kind === "look" ? partOf(ask.part)?.session : null) ?? null,
          )}
        />
      ))}
    </RowGroup>
  );
}

function Ask({
  ask,
  store,
  mission,
  detail,
  disabled,
  session,
  look,
}: {
  ask: MissionAsk;
  store: Missions;
  mission: string;
  detail: string;
  disabled: boolean;
  /** Where the thing to look at is. */
  session: Session | undefined;
  /** Opens that session. */
  look: (() => void) | undefined;
}) {
  const { busy, failure, call } = useCall(store);
  const [words, setWords] = useState("");
  const [isReviewing, setReviewing] = useState(false);
  const looks = ask.kind === "look";
  const work = useShownWork(session?.id, ask.item);
  const kept = work?.state === "ready" && session ? { item: work, session } : undefined;
  const state = work && (kept ? proofKinds[work.shows.kind] : "Not kept any more");
  const answer = (text = looks && ask.blocks ? "Looks good" : undefined) =>
    void call("missions.answer", { id: mission, ask: ask.id, ...(text && { text }) });
  const isLocked = useAnswerLock() !== null;
  const off = disabled || busy || isLocked;
  return (
    <ItemRow tone="asks" title={ask.text} detail={[state, detail].filter(Boolean).join(" · ")}>
      {look && (
        <Button
          size="small"
          variant={looks ? "primary" : "default"}
          onClick={kept ? () => setReviewing(true) : look}
        >
          Look
        </Button>
      )}
      {ask.choices.map((choice, index) => (
        <Button
          key={choice}
          size="small"
          variant={index === 0 && !looks ? "primary" : "default"}
          disabled={off}
          onClick={() => answer(choice)}
        >
          {choice}
        </Button>
      ))}
      {looks && ask.choices.length === 0 && (
        <Button size="small" disabled={off} onClick={() => answer()}>
          Looks good
        </Button>
      )}
      <form
        className="flex w-full min-w-0 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (words.trim() && !off) answer(words.trim());
        }}
      >
        <Input
          aria-label={looks ? `What to change about ${ask.text}` : `Your answer to ${ask.text}`}
          placeholder={looks ? "What should be different?" : "Your answer"}
          value={words}
          readOnly={isLocked}
          onChange={(event) => setWords(event.target.value)}
        />
        {words.trim() && (
          <Button type="submit" variant="primary" disabled={off}>
            Send
          </Button>
        )}
      </form>
      <LockedLine />
      <Failure>{failure}</Failure>
      {isReviewing && kept && (
        <ProofReview
          {...kept}
          close={() => setReviewing(false)}
          onSent={(hasNotes) =>
            answer(hasNotes ? "I sent my notes on it to its session." : undefined)
          }
        />
      )}
    </ItemRow>
  );
}
