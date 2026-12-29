import type { MissionAsk } from "@whaleshark/protocol";
import { useState } from "react";
import { proofKinds, ProofReview } from "../proofs";
import { RequestCard } from "../requests";
import { SourceProvider, useMinuteClock, useSource, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { openById, useCall } from "./act";
import { Failure, ItemRow, RowGroup } from "./rows";
import type { MissionDetail, Missions } from "../sessions";
import { useShownWork, waits, type useSessionsOf, type WaitingSession } from "./use";
import { lasting } from "./words";

interface NeedsYouProps {
  store: Missions;
  detail: MissionDetail;
  sessions: ReturnType<typeof useSessionsOf>;
  /** What waits in sessions on other computers that belong to the project. */
  away: readonly WaitingSession[];
  disabled: boolean;
  /** Shows the chat, where the coordinator's own requests are answered. */
  toChat: () => void;
}

/** Everything in a project that the person can answer, or nothing when there is nothing. */
export function NeedsYou({ store, detail, sessions, away, disabled, toChat }: NeedsYouProps) {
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
  const waitText = (at: number) => {
    const text = lasting(now - at);
    return text === "just now" ? text : `waiting ${text}`;
  };
  if (!asking.length && !asks.length) return null;
  return (
    <RowGroup title="Needs you">
      {asking.map((session) => {
        const part = partOf(session.mission?.part);
        if (session.id === sessions.get(mission.session)?.id)
          return (
            <ItemRow
              key={session.id}
              tone="asks"
              title="The coordinator asks for something"
              detail={waitText(session.request.at)}
              onOpen={toChat}
            />
          );
        return (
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
                      {part?.title ?? session.title} · {waitText(session.request.at)}
                    </button>
                  ),
                }}
              />
            </SourceProvider>
          </li>
        );
      })}
      {asks.map((ask) => (
        <Ask
          key={ask.id}
          ask={ask}
          store={store}
          mission={mission.id}
          disabled={disabled}
          detail={[partOf(ask.part)?.title, waitText(ask.at)].filter(Boolean).join(" · ")}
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
  const off = disabled || busy;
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
          onChange={(event) => setWords(event.target.value)}
        />
        {words.trim() && (
          <Button type="submit" variant="primary" disabled={off}>
            Send
          </Button>
        )}
      </form>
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
