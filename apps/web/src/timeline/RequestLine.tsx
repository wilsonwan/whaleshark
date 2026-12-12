import { OriginLine, useOrigin } from "../sessions/Origin";
import { Check, CircleMinus, Hand } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { requestTitle, type QuestionAnswer, type RequestRecord } from "../requests/model";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";
import type { RequestItem } from "./model";

/** What a request line shows at its right end. */
export function requestLineEnd(record: RequestRecord): string {
  switch (record.outcome) {
    case "open":
      return "Waiting for you";
    case "declined":
      return "Declined";
    case "dismissed":
      return "Dismissed";
    case "cancelled":
      return "Cancelled";
    case "answered":
      break;
  }
  if ("choice" in record) return record.choice.label;
  if ("trusted" in record) return record.trusted ? "Trusted" : "Not trusted";
  return record.details.kind === "secret" ? "Provided" : "Answered";
}

/** How a request line's icon reads: waiting, answered, or refused in some way. */
export function requestLineMark(record: RequestRecord): "open" | "answered" | "refused" {
  if (record.outcome === "open") return "open";
  if (record.outcome !== "answered") return "refused";
  return "choice" in record && !record.choice.allows ? "refused" : "answered";
}

const marks: Record<ReturnType<typeof requestLineMark>, ReactNode> = {
  open: <Hand data-mark="open" className="text-appr-badge-fg" />,
  answered: <Check data-mark="answered" className="text-done" />,
  refused: <CircleMinus data-mark="refused" className="text-muted" />,
};

/** An answer in words: the options chosen, then the written answer. */
export function answerText(answer: QuestionAnswer | undefined): string {
  const parts = [...(answer?.chosen ?? [])];
  if (answer?.written) parts.push(answer.written);
  return parts.length > 0 ? parts.join(", ") : "No answer";
}

/** Each question of a closed question request, with its answer. */
function Answers({ record }: { record: RequestRecord & { details: { kind: "question" } } }) {
  const answers = "answers" in record ? record.answers : [];
  return (
    <dl className="mt-1 flex flex-col gap-2 rounded-lg border border-line bg-surface px-3 py-2">
      {record.details.questions.map((question, index) => (
        <div key={index} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-small text-muted wrap-anywhere">{question.text}</dt>
          <dd className="whitespace-pre-wrap wrap-anywhere">{answerText(answers[index])}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
  A request the agent made, as one line: a mark, its title, and at the right end how it stands.
  An answered or dismissed question opens to show its answers.
*/
export function RequestLine({ item }: { item: RequestItem }) {
  const keepInPlace = useKeepInPlace();
  const [open, setOpen] = useState(false);
  const id = useId();
  const title = requestTitle(item.details);
  const end = requestLineEnd(item);
  const opens =
    item.details.kind === "question" &&
    (item.outcome === "answered" || item.outcome === "dismissed");

  const handler = useOrigin(opens && "answeredBy" in item ? item.answeredBy?.session : undefined);
  const description = handler ? `${end} by ${handler.name}` : undefined;
  const row = (
    <>
      <span
        aria-hidden
        className="inline-flex shrink-0 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[2]"
      >
        {marks[requestLineMark(item)]}
      </span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {item.outcome === "open" ? (
        <Badge variant="approval">{end}</Badge>
      ) : handler ? null : (
        <span data-end className="shrink-0 text-small text-muted">
          {end}
        </span>
      )}
    </>
  );
  const rowClass = "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-ui";
  const name = `${title}, ${end}`;

  return (
    <article aria-label={title} aria-description={description} className="-mx-1.5 min-w-0">
      {opens ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={name}
            aria-description={description}
            onClick={() => keepInPlace(() => setOpen((value) => !value))}
            className={cx(rowClass, "text-left hover:bg-hover")}
          >
            {row}
          </button>
          {handler && <OriginLine label={`${end} by`} origin={handler} />}
          <div id={id} hidden={!open} className="px-1.5">
            {open && item.details.kind === "question" ? (
              <Answers record={item as RequestRecord & { details: { kind: "question" } }} />
            ) : null}
          </div>
        </>
      ) : (
        <div className={rowClass}>
          <span className="sr-only">{name}</span>
          <span aria-hidden className="contents">
            {row}
          </span>
        </div>
      )}
    </article>
  );
}
