import { Check, CircleMinus } from "lucide-react";
import {
  allowedOf,
  allowedForSession,
  endedTogetherWords,
  endedWords,
  filesNamed,
  type PlacedApproval,
  type QuestionAnswer,
  type RequestRecord,
  requestTitle,
  questionTitle,
} from "../requests";
import { SentFiles } from "../pictures";
import { OriginLine, useOrigin } from "../sessions";
import { RequestButton } from "./RequestButton";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import { joinedWith } from "./joined-requests";
import type { RequestItem } from "./model";
import { useSessionAgent } from "./session-agent";

const mark = (record: RequestRecord) =>
  record.outcome === "answered" && !("choice" in record && !record.choice.allows)
    ? "answered"
    : "refused";

/** An answer in words: the options chosen, then the written answer. */
export function answerText(answer: QuestionAnswer | undefined): string {
  const parts = [...(answer?.chosen ?? [])];
  if (answer?.written) parts.push(answer.written);
  return parts.length > 0 ? parts.join(", ") : answer?.attachments?.length ? "" : "No answer";
}

function Answers({
  record,
  item,
}: {
  item: string;
  record: RequestRecord & { details: { kind: "question" } };
}) {
  const answers = "answers" in record ? record.answers : [];
  return (
    <dl className="mt-1 flex flex-col gap-2 rounded-card bg-fill px-3 py-2">
      {record.details.questions.map((question, index) => (
        <div key={index} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-small text-muted wrap-anywhere">{questionTitle(question)}</dt>
          <dd className="whitespace-pre-wrap wrap-anywhere">
            {answerText(answers[index])}
            {answers[index]?.attachments && (
              <SentFiles item={item} files={answers[index].attachments} />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Files({ asked }: { asked: readonly PlacedApproval[] }) {
  return (
    <ul className="mt-1 flex flex-col gap-1 rounded-card bg-fill px-3 py-2 text-small">
      {asked.map((item) => {
        const { name, folder } = filesNamed(item.details);
        const allowed = allowedOf(item);
        return (
          <li key={item.request} className="flex min-w-0 flex-wrap gap-x-1.5 wrap-anywhere">
            <Revealed text={name} />
            {folder ? (
              <span className="text-muted">
                <Revealed text={folder} />
              </span>
            ) : null}
            {allowed === null ? null : (
              <span className="ml-auto text-muted">
                {allowedForSession(item)
                  ? "Allowed for this session"
                  : allowed
                    ? "Allowed"
                    : "Denied"}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const lineClass =
  "flex w-fit max-w-full min-w-0 items-center gap-2 rounded-row py-0.5 text-small text-muted";

export function RequestLine({ item }: { item: RequestItem }) {
  const { open, trigger, panel } = useDisclosure();
  const agent = useSessionAgent()?.name ?? "The agent";
  const joined = joinedWith(item);
  const opensQuestion = item.details.kind === "question" && item.outcome !== "open";
  const opens = opensQuestion || joined.length > 0;
  const handler = useOrigin(
    opensQuestion && item.outcome !== "cancelled" && "answeredBy" in item
      ? item.answeredBy?.session
      : undefined,
  );
  if (item.outcome === "open")
    return <RequestButton id={item.request} title={requestTitle(item.details, agent)} />;
  const answer = "answers" in item ? item.answers.map(answerText).filter(Boolean).join(" · ") : "";
  const dialog =
    item.details.kind === "question" && item.details.questions[0].piDialog
      ? questionTitle(item.details.questions[0])
      : null;
  const words = joined.length ? endedTogetherWords(joined) : endedWords(item);
  const state = mark(item);
  const Mark = state === "answered" ? Check : CircleMinus;
  const row = (
    <>
      <Mark aria-hidden data-mark={state} className="size-3.5 shrink-0" />
      <span
        className={cx(
          "min-w-0",
          allowedForSession(item) || (item.details.kind === "approval" && item.details.folderChoice)
            ? "wrap-anywhere"
            : "truncate",
        )}
        title={words}
      >
        <Revealed
          text={
            joined.length ? endedWords(item) : answer ? (dialog ?? words) + " · " + answer : words
          }
        />
      </span>
    </>
  );
  if (!opens) return <article className={lineClass}>{row}</article>;
  return (
    <article className="flex min-w-0 flex-col">
      <div className="-mx-1.5 flex min-w-0 items-center gap-1">
        <DisclosureButton
          {...trigger}
          arrow={false}
          aria-label={words}
          aria-description={joined.length ? endedWords(item) : undefined}
          className={cx(lineClass, "px-1.5")}
        >
          {row}
        </DisclosureButton>
        {handler && <OriginLine label="by" origin={handler} />}
      </div>
      <div {...panel}>
        {open && joined.length ? <Files asked={joined} /> : null}
        {open && item.details.kind === "question" ? (
          <Answers
            item={item.id}
            record={item as RequestRecord & { details: { kind: "question" } }}
          />
        ) : null}
      </div>
    </article>
  );
}
