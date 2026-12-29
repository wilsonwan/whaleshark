import { Check, ChevronRight, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { PicturesSession, SentFiles } from "../pictures";
import { choiceWords, type QuestionAnswer, TakenChoices } from "../requests";
import { ready, useConnection } from "../sessions";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { useNear } from "../ui/use-near";
import type { AnsweredQuestion } from "./chat-cards";

const firstLine = (text: string) => text.trim().split("\n")[0]!;

/** An answer in one line: the choices, the beginning of what was written, or the files. */
function inShort({ chosen, written, attachments = [] }: QuestionAnswer): string {
  const words = chosen.map((label) => choiceWords(label).words);
  if (written?.trim()) words.push(firstLine(written));
  return (words.length ? words : attachments.map(({ name }) => name)).join(", ") || "No answer";
}

function shortAnswer(item: AnsweredQuestion): string | null {
  if (item.outcome !== "answered") return null;
  const { answers } = item;
  return answers.length === 1 ? inShort(answers[0]!) : `${answers.length} questions answered`;
}

const noAnswer: QuestionAnswer = { chosen: [], written: null };

function Answers({ item }: { item: AnsweredQuestion }) {
  const { questions } = item.details;
  const answers = item.outcome === "answered" ? item.answers : [];
  return questions.map((question, index) => {
    const { chosen, written, attachments = [] } = answers[index] ?? noAnswer;
    const isEmpty = !chosen.length && !written?.trim() && !attachments.length;
    return (
      <div key={index} className="flex min-w-0 flex-col gap-1.5">
        {questions.length > 1 && (
          <p className="font-medium wrap-anywhere">
            <Revealed text={question.text} />
          </p>
        )}
        {question.options.length > 0 && (
          <TakenChoices
            choices={question.options}
            taken={chosen}
            mark={
              <Check aria-label="Chosen" className="mt-0.5 size-4 shrink-0 stroke-2 text-primary" />
            }
          />
        )}
        {written?.trim() && (
          <p className="whitespace-pre-wrap wrap-anywhere">
            <Revealed text={written} />
          </p>
        )}
        {attachments.length > 0 && <SentFiles item={item.id} files={attachments} />}
        {isEmpty && (
          <p className="text-small text-muted">
            {item.outcome === "answered" ? "No answer" : "Closed without an answer"}
          </p>
        )}
      </div>
    );
  });
}

/** A question that no longer waits: two lines that open to all that was asked and answered. */
export function AnsweredCard({
  name,
  question,
  item,
  session,
  onRead,
  open: openButton,
}: {
  /** Names the card until its words were read. */
  name: string;
  /** The question, when it was read while it was open. */
  question: string | undefined;
  item: AnsweredQuestion | undefined;
  session: string;
  /** Reads the answer. */
  onRead: () => void;
  open: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const keep = useKeepInPlace();
  const panel = useId();
  const { place, near } = useNear<HTMLDivElement>();
  const isConnected = ready(useConnection());
  const isMissing = !item && near && isConnected;
  useEffect(() => {
    if (isMissing) onRead();
  }, [isMissing, onRead]);
  const answer = item && shortAnswer(item);
  const Mark = answer === null ? X : Check;
  return (
    <div
      ref={place}
      className="w-full max-w-140 min-w-0 rounded-card bg-fill outline-offset-2 outline-accent group-focus-visible/card:outline-2"
    >
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={panel}
        onClick={() => keep(() => setOpen(!isOpen))}
        className="flex min-h-13 w-full min-w-0 items-center gap-2.5 rounded-card px-4 py-1.5 text-left transition-[background-color] hover:bg-hover"
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cx("text-ui", isOpen ? "wrap-anywhere" : "truncate")}>
            <Revealed text={item?.details.questions[0].text ?? question ?? name} />
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-small text-muted">
            {item ? (
              <>
                <Mark
                  aria-hidden
                  data-mark={answer === null ? "closed" : "answered"}
                  className="size-3.5 shrink-0"
                />
                <span className="min-w-0 truncate">
                  <Revealed text={answer ?? "Closed"} />
                </span>
              </>
            ) : isConnected ? (
              "Loading the answer…"
            ) : (
              "Its computer is away"
            )}
          </span>
        </span>
        <ChevronRight
          aria-hidden
          className={cx("size-4 shrink-0 text-muted transition-[rotate]", isOpen && "rotate-90")}
        />
      </button>
      <div id={panel} hidden={!isOpen}>
        {isOpen && (
          <div className="flex min-w-0 flex-col gap-4 px-4 pt-1 pb-3.5 text-ui">
            {item && (
              <PicturesSession.Provider value={session}>
                <Answers item={item} />
              </PicturesSession.Provider>
            )}
            <div className="flex justify-end">{openButton}</div>
          </div>
        )}
      </div>
    </div>
  );
}
