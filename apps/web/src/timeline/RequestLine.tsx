import { Check, CircleMinus, Hand } from "lucide-react";
import {
  allowedOf,
  endedTogetherWords,
  endedWords,
  filesNamed,
  type PlacedApproval,
  type QuestionAnswer,
  type RequestRecord,
  requestTitle,
} from "../requests";
import { SentFiles } from "../pictures";
import { OriginLine, useOrigin } from "../sessions";
import { Badge } from "../ui/Badge";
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
          <dt className="text-small text-muted wrap-anywhere">{question.text}</dt>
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
              <span className="ml-auto text-muted">{allowed ? "Allowed" : "Denied"}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const lineClass =
  "flex w-fit max-w-full min-w-0 items-center gap-2 rounded-row py-0.5 text-small text-muted";

/**
  A request that is not the one shown as a card: one that ended, or one that waits its turn. An
  answered or dismissed question opens to show its answers, and several requests asked as one to show each.
*/
export function RequestLine({ item }: { item: RequestItem }) {
  const { open, trigger, panel } = useDisclosure();
  const agent = useSessionAgent()?.name ?? "The agent";
  const joined = joinedWith(item);
  const opensQuestion =
    item.details.kind === "question" &&
    (item.outcome === "answered" || item.outcome === "dismissed");
  const opens = opensQuestion || joined.length > 0;
  const handler = useOrigin(
    opensQuestion && "answeredBy" in item ? item.answeredBy?.session : undefined,
  );
  if (item.outcome === "open")
    return (
      <article className={lineClass}>
        <Hand aria-hidden className="size-3.5 shrink-0 text-appr-badge-fg" />
        <span className="min-w-0 truncate">
          <Revealed text={requestTitle(item.details, agent)} />
        </span>
        <Badge variant="approval">Waiting for you</Badge>
      </article>
    );
  const words = joined.length ? endedTogetherWords(joined) : endedWords(item);
  const state = joined.some(allowedOf) ? "answered" : mark(item);
  const Mark = state === "answered" ? Check : CircleMinus;
  const row = (
    <>
      <Mark aria-hidden data-mark={state} className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate" title={words}>
        <Revealed text={words} />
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
