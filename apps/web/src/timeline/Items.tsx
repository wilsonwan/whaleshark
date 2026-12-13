import { useScheduleLabel } from "../schedules/Links";
import { LimitStop } from "../usage/LimitStop";
import { OriginLine, useOrigin } from "../sessions/Origin";
import type { SessionHold } from "@whaleshark/protocol";
import { Revealed } from "../ui/Revealed";
import { PageCard } from "../pages/PageCard";
import { AttachmentChips } from "../composer/AttachmentChips";
import { uploaded } from "../composer/drafts";
import { CircleAlert, CirclePause, CircleStop, Info, LoaderCircle } from "lucide-react";
import { memo, type ReactNode } from "react";
import { Markdown } from "../markdown/Markdown";
import { cx } from "../ui/classes";
import {
  outcomeLabels,
  type AgentMessage,
  type TimelineItem,
  type TurnEnd,
  type TurnOutcome,
  type UserMessage,
} from "./model";
import { AgentSwitchLine } from "./AgentSwitchLine";
import { CompactionLine } from "./CompactionLine";
import { EditCards, type EditCall } from "./EditCards";
import { fullTime, messageTime } from "./time";
import { RequestLine } from "./RequestLine";
import { SubagentLine } from "./SubagentLine";
import { ThinkingLine } from "./ThinkingLine";
import { ToolLine, type LineCall } from "./ToolLine";

/**
  Whether an agent message gets a header: after a user message or a turn end, after an agent
  message by another author, or as the first item loaded.
*/
export function showsHeader(previous: TimelineItem | undefined, item: AgentMessage): boolean {
  return !previous || previous.kind !== "agent" || previous.author !== item.author;
}

/** A tool call drawn as a line, not as edit cards. */
export const isToolLine = (item: TimelineItem | undefined): item is LineCall =>
  item?.kind === "tool" && item.tool.kind !== "edit";

export const isLine = (item: TimelineItem | undefined) =>
  isToolLine(item) ||
  item?.kind === "subagent" ||
  item?.kind === "request" ||
  item?.kind === "thinking" ||
  item?.kind === "compaction";

export const isTurnPart = (item: TimelineItem) =>
  item.kind === "tool" || item.kind === "request" || item.kind === "subagent";

function watchLabel(id?: string) {
  return id && /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2 ** 31 - 1
    ? "From watching #" + id
    : "From watching a pull request";
}

function UserMessageView({ item }: { item: UserMessage }) {
  const sender = useOrigin(item.from?.session);
  const scheduled = item.automatic === "schedule";
  const schedule = useScheduleLabel(scheduled ? item.automaticId : undefined);
  const automatic =
    item.automatic === "watch"
      ? watchLabel(item.automaticId)
      : scheduled
        ? schedule.label
        : item.automatic === "job-ended"
          ? "Sent when a job ended"
          : item.automatic === "limit-reset"
            ? "Sent by Whaleshark after the limit reset"
            : null;
  return (
    <article
      aria-label={automatic ?? (sender ? `Message from ${sender.name}` : "You")}
      className="flex justify-end"
    >
      <div className="max-w-[85%] min-w-0 rounded-lg border border-user-msg-border bg-user-msg px-3.5 py-2.5">
        {automatic && (
          <p className="text-meta text-muted">{scheduled ? schedule.line : automatic}</p>
        )}
        {sender && <OriginLine label="From" origin={sender} />}
        {sender ? (
          <p className="whitespace-pre-wrap wrap-anywhere">
            <Revealed text={item.text} controls />
          </p>
        ) : (
          item.text && <Markdown text={item.text} breaks />
        )}
        <AttachmentChips chips={uploaded(item.attachments)} />
      </div>
    </article>
  );
}

function AgentHeader({ item, now }: { item: AgentMessage; now: number }) {
  return (
    <header className="flex items-baseline gap-3">
      <span className="min-w-0 flex-1 truncate">
        <span className="text-ui font-semibold">{item.author}</span>
        {item.model ? <span className="text-muted"> · {item.model}</span> : null}
      </span>
      <time
        dateTime={new Date(item.time).toISOString()}
        title={fullTime(item.time)}
        className="shrink-0 text-meta text-subtle"
      >
        {messageTime(item.time, now)}
      </time>
    </header>
  );
}

function AgentMessageView({
  item,
  header,
  now,
}: {
  item: AgentMessage;
  header: boolean;
  now: number;
}) {
  return (
    <article aria-label={item.author} className="flex min-w-0 flex-col gap-1.5">
      {header ? <AgentHeader item={item} now={now} /> : null}
      <div data-body>
        <Markdown text={item.text} streaming={item.streaming} />
      </div>
    </article>
  );
}

const outcomeIcons: Record<TurnOutcome, ReactNode> = {
  stopped: <CircleStop />,
  interrupted: <CirclePause />,
  failed: <CircleAlert className="text-error" />,
};

function TurnEndView({ item }: { item: TurnEnd }) {
  return (
    <article aria-label={outcomeLabels[item.outcome]} className="flex flex-col gap-1">
      <p className="flex items-center gap-1.5 text-meta text-muted [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]">
        <span aria-hidden className="inline-flex">
          {outcomeIcons[item.outcome]}
        </span>
        {outcomeLabels[item.outcome]}
      </p>
      {item.outcome === "failed" && item.limit && <LimitStop {...item.limit} />}
      {item.outcome === "failed" ? (
        <p className="text-small whitespace-pre-wrap text-muted wrap-anywhere">{item.error}</p>
      ) : null}
    </article>
  );
}

function UnknownLine() {
  return (
    <p className="flex items-center gap-1.5 text-meta text-muted [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]">
      <Info aria-hidden />
      This item needs a newer version of the app.
    </p>
  );
}

/** One item of the timeline. It is drawn again only when its version or its header changes. */
export const TimelineEntry = memo(function TimelineEntry({
  item,
  header,
  tight = false,
  now,
}: {
  item: TimelineItem;
  /** For an agent message, whether it shows its header. */
  header: boolean;
  /** Whether it follows a line closely, as a line after another does. */
  tight?: boolean;
  /** The time the view opened, which decides how times read. */
  now: number;
}) {
  let content: ReactNode;
  switch (item.kind) {
    case "user":
      content = <UserMessageView item={item} />;
      break;
    case "agent":
      content = <AgentMessageView item={item} header={header} now={now} />;
      break;
    case "turn-end":
      content = <TurnEndView item={item} />;
      break;
    case "tool":
      content =
        item.tool.kind === "edit" ? (
          <EditCards call={item as EditCall} />
        ) : (
          <ToolLine call={item as LineCall} />
        );
      break;
    case "request":
      content = <RequestLine item={item} />;
      break;
    case "thinking":
      content = <ThinkingLine item={item} />;
      break;
    case "subagent":
      content = <SubagentLine item={item} />;
      break;
    case "compaction":
      content = <CompactionLine item={item} />;
      break;
    case "agent-switch":
      content = <AgentSwitchLine item={item} />;
      break;
    case "notice":
      content = (
        <div
          role="note"
          aria-label="Session notice"
          className="min-w-0 rounded-md border-l-2 border-line-strong bg-surface px-3 py-2"
        >
          <Markdown text={item.text} reveal />
        </div>
      );
      break;
    case "page":
      content = <PageCard item={item} now={now} />;
      break;
    case "unknown":
      content = <UnknownLine />;
      break;
  }
  return (
    // Items sit 16px apart, and consecutive lines 4px.
    <div data-seq={item.seq} className={cx("min-w-0", tight && "-mt-[12px]")}>
      {content}
    </div>
  );
});

/** Shown below the last item while the session is working. */
export function WorkingIndicator({ hold, now }: { hold: SessionHold | null; now: number }) {
  return (
    <p className="flex items-center gap-1.5 text-meta text-muted wrap-anywhere">
      <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin text-working" />
      {hold ? (
        <span>
          In the background: <Revealed text={hold.reason} /> until {messageTime(hold.until, now)}
        </span>
      ) : (
        "Working"
      )}
    </p>
  );
}
