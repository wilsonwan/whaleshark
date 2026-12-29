import type { MissionAsk } from "@whaleshark/protocol";
import { type ReactNode, useId, useState } from "react";
import { proofKinds, ProofReview } from "../proofs";
import { chatCardFocus, ChoiceRows } from "../requests";
import { type Missions, type Session, useSource } from "../sessions";
import { LockedLine, useAnswerLock } from "../ui/AnswerLock";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";
import { CardActions } from "../ui/NeedsYouCard";
import { Revealed } from "../ui/Revealed";
import { openById, useCall } from "./act";
import { Failure } from "./rows";
import type { ChatCards } from "./chat-cards";
import { useShownWork } from "./use";

/** What the coordinator asks, in its chat. One press on a choice is the answer. */
export function AskCard({
  ask,
  cards,
  store,
  mission,
  isOff,
  settled,
  session,
  look,
  beside,
}: {
  ask: MissionAsk;
  cards: ChatCards;
  store: Missions;
  mission: string;
  isOff: boolean;
  /** Whether the card has stood still long enough to be answered. */
  settled: () => boolean;
  /** Where the thing to look at is. */
  session: Session | undefined;
  /** The session that Look opens, by its id. */
  look: string | undefined;
  /** The buttons that do not answer. */
  beside: ReactNode;
}) {
  const source = useSource();
  const textId = useId();
  const { busy, failure, call } = useCall(store);
  const [words, setWords] = useState(() => cards.wordsFor(ask.id));
  const [sending, setSending] = useState<number | "words" | null>(null);
  const [isAnswered, setAnswered] = useState(false);
  const [isReviewing, setReviewing] = useState(false);
  const looks = ask.kind === "look";
  const work = useShownWork(session?.id, ask.item);
  const kept = work?.state === "ready" && session ? { item: work, session } : undefined;
  const state = work && (kept ? proofKinds[work.shows.kind] : "Not kept any more");
  const choices = ask.choices.length ? ask.choices : looks ? ["Looks good"] : [];
  const isLocked = useAnswerLock() !== null;
  const isOver = isOff || busy || isAnswered;
  const cannot = isOver || isLocked;
  const written = words.trim();
  const write = (text: string) => {
    setWords(text);
    cards.write(ask.id, text);
  };
  /**
   * `by` is the choice that was pressed, or null for what was said about the work itself. That is
   * sent from a locked card too, so that the server says why it does not count.
   */
  async function answer(text: string | undefined, by: number | "words" | null) {
    if (isOver || (isLocked && by !== null)) return;
    setSending(by);
    // The ask can be gone before the reply comes. Only what was not sent stays then.
    if (by === "words") cards.write(ask.id, "");
    const taken = await call("missions.answer", {
      id: mission,
      ask: ask.id,
      ...(text && { text }),
    });
    setSending(null);
    if (!taken) {
      if (by === "words") cards.write(ask.id, words);
      return;
    }
    setAnswered(true);
    if (by !== "words") cards.moveWords(ask.id);
  }
  const saysGood = ask.blocks ? "Looks good" : undefined;
  return (
    <div
      className={cx(
        "flex w-full max-w-140 min-w-0 flex-col gap-3 rounded-card border border-appr-border bg-fill px-4 py-3.5 text-ui",
        chatCardFocus,
      )}
    >
      <div className="-mx-1 flex max-h-[max(--spacing(24),45cqh)] min-w-0 flex-col gap-2 overflow-y-auto px-1 py-0.5">
        <p id={textId} className="font-medium whitespace-pre-line wrap-anywhere">
          <Revealed text={ask.text} />
        </p>
        {state && <p className="text-small text-muted">{state}</p>}
        {looks && look !== undefined && (
          <Button
            variant="primary"
            className="self-start"
            onClick={() => (kept ? setReviewing(true) : openById(source, look))}
          >
            Look
          </Button>
        )}
        {choices.length > 0 && (
          <ChoiceRows
            choices={choices.map((label) => ({ label }))}
            label={ask.text}
            sending={typeof sending === "number" ? sending : null}
            isOff={cannot}
            onChoose={(index) => {
              if (!settled()) return;
              void answer(ask.choices[index] ?? saysGood, index);
            }}
          />
        )}
      </div>
      <form
        className="flex w-full min-w-0 items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (written && settled()) void answer(written, "words");
        }}
      >
        <Input
          aria-label={looks ? "What should be different?" : "Your answer"}
          aria-describedby={textId}
          placeholder={looks ? "What should be different?" : "Your answer"}
          value={words}
          readOnly={cannot}
          onChange={(event) => write(event.target.value)}
        />
        {written && (
          <Button type="submit" variant="primary" disabled={cannot} focusableWhenDisabled>
            Send
          </Button>
        )}
      </form>
      <LockedLine />
      <Failure>{failure}</Failure>
      <CardActions>
        <div className="flex min-w-0 flex-wrap gap-1">{beside}</div>
      </CardActions>
      {isReviewing && kept && (
        <ProofReview
          {...kept}
          close={() => setReviewing(false)}
          onSent={(hasNotes) =>
            void answer(hasNotes ? "I sent my notes on it to its session." : saysGood, null)
          }
        />
      )}
    </div>
  );
}
