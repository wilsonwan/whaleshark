import { QuoteContext, selectedMessage } from "../composer/quote";
import { useScheduleLabel } from "../schedules/Links";
import { LimitStop } from "../usage/LimitStop";
import { OriginLine, useOrigin } from "../sessions/Origin";
import type { SessionHold } from "@whaleshark/protocol";
import { Revealed } from "../ui/Revealed";
import { VisualItem } from "../pages/VisualItem";
import { AttachmentChips } from "../composer/AttachmentChips";
import { uploaded } from "../composer/drafts";
import {
  CircleAlert,
  CirclePause,
  CircleStop,
  Info,
  Clock,
  Check,
  Copy,
  Reply,
} from "lucide-react";
import { memo, useContext, useState, useEffect, type ReactNode } from "react";
import { Markdown } from "../markdown/Markdown";
import { ReadAloudButton } from "../read-aloud/ReadAloudButton";
import { cx } from "../ui/classes";
import {
  outcomeLabels,
  type AgentMessage,
  type TimelineItem,
  type TurnEnd,
  type TurnOutcome,
  type UserMessage,
} from "./model";
import { openAgentSettings } from "../agents/open";
import { AgentSwitchLine } from "./AgentSwitchLine";
import { useSessionAgent } from "./session-agent";
import { CompactionLine } from "./CompactionLine";
import { FileActivity } from "./EditCards";
import { fullTime, messageTime } from "./time";
import { RequestLine } from "./RequestLine";
import { SubagentLine } from "./SubagentLine";
import { ThinkingLine } from "./ThinkingLine";
import type { FileCall } from "./reader";
import { ToolLine, type LineCall } from "./ToolLine";

function watchLabel(id?: string) {
  return id && /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2 ** 31 - 1
    ? "From watching #" + id
    : "From watching a pull request";
}

function UserMessageView({ item, now }: { item: UserMessage; now: number }) {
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
      className="group flex flex-col items-end gap-1"
    >
      <div className="max-w-[85%] min-w-0 rounded-card bg-user-msg px-3.5 py-2.5">
        {automatic && (
          <p className="text-meta text-muted">{scheduled ? schedule.line : automatic}</p>
        )}
        {sender && <OriginLine label="From" origin={sender} />}
        <div data-quote-body>
          {sender ? (
            <p className="whitespace-pre-wrap wrap-anywhere">
              <Revealed text={item.text} controls />
            </p>
          ) : (
            item.text && <Markdown text={item.text} breaks />
          )}
        </div>
        <AttachmentChips chips={uploaded(item.attachments)} />
      </div>
      <MessageMeta item={item} now={now} />
    </article>
  );
}

function MessageMeta({ item, now }: { item: UserMessage | AgentMessage; now: number }) {
  const quote = useContext(QuoteContext);
  const [status, setStatus] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(item.text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <div className="flex min-h-6 items-center gap-1.5 text-meta text-muted">
      <time dateTime={new Date(item.time).toISOString()} title={fullTime(item.time)}>
        {messageTime(item.time, now)}
      </time>
      {item.text && (
        <button
          type="button"
          title="Copy message"
          aria-label={status === "copied" ? "Copied" : "Copy message"}
          onClick={() => void copy()}
          className="rounded-mark p-1 hover:bg-hover hover:text-primary [@media(hover:hover)]:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
        >
          {status === "copied" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </button>
      )}
      {item.kind === "agent" && !item.streaming && item.text && (
        <ReadAloudButton item={item.id} text={item.text} />
      )}
      {quote && item.text && (
        <button
          type="button"
          title="Quote reply"
          aria-label="Quote reply"
          className="rounded-mark p-1 hover:bg-hover hover:text-primary [@media(hover:hover)]:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const article = event.currentTarget.closest("article");
            const selected = article && selectedMessage(article);
            quote(selected?.text ?? item.text, true);
          }}
        >
          <Reply className="size-3.5" />
        </button>
      )}
      {status === "failed" && <span role="alert">Could not copy</span>}
    </div>
  );
}

function AgentMessageView({ item, now }: { item: AgentMessage; now: number }) {
  return (
    <article
      aria-label={item.author}
      data-item={item.id}
      className="group flex min-w-0 flex-col gap-1"
    >
      <div data-body data-quote-body>
        <Markdown text={item.text} streaming={item.streaming} />
      </div>
      <MessageMeta item={item} now={now} />
    </article>
  );
}

const outcomeIcons: Record<TurnOutcome, ReactNode> = {
  stopped: <CircleStop />,
  interrupted: <CirclePause />,
  failed: <CircleAlert className="text-error" />,
};

function TurnEndView({ item }: { item: TurnEnd }) {
  const agent = useSessionAgent();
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
      {item.outcome === "failed" && !item.limit && agent ? (
        <button
          type="button"
          className="self-start text-small text-muted underline hover:text-primary"
          onClick={() => openAgentSettings(agent.id)}
        >
          Open {agent.name} in Settings
        </button>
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

export const TimelineEntry = memo(function TimelineEntry({
  item,
  full = false,
  reasoning = false,
  tight = false,
  target = false,
  now,
}: {
  item: TimelineItem;
  header?: boolean;
  full?: boolean;
  reasoning?: boolean;
  /** Whether it follows a line closely, as a line after another does. */
  tight?: boolean;
  /** Marked as the place the person asked to go to. */
  target?: boolean;
  /** The time the view opened, which decides how times read. */
  now: number;
}) {
  let content: ReactNode;
  switch (item.kind) {
    case "user":
      content = <UserMessageView item={item} now={now} />;
      break;
    case "agent":
      content = <AgentMessageView item={item} now={now} />;
      break;
    case "turn-end":
      content = <TurnEndView item={item} />;
      break;
    case "tool":
      content =
        item.tool.kind === "edit" ? (
          <FileActivity calls={[item as FileCall]} full={full} />
        ) : (
          <ToolLine call={item as LineCall} full={full} />
        );
      break;
    case "request":
      content = <RequestLine item={item} />;
      break;
    case "thinking":
      content = <ThinkingLine item={item} expanded={reasoning} />;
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
          className="min-w-0 rounded-row border-l-2 border-line-strong bg-fill px-3 py-2"
        >
          <Markdown text={item.text} reveal />
        </div>
      );
      break;
    case "page":
      content = <VisualItem item={item} />;
      break;
    case "unknown":
      content = <UnknownLine />;
      break;
  }
  return (
    <div
      data-seq={item.seq}
      data-target={target ? "" : undefined}
      className={cx(
        "min-w-0 rounded-card outline-2 outline-offset-4 outline-transparent transition-[outline-color] duration-(--motion-panel)",
        tight && "-mt-[12px]",
        target && "outline-accent-border",
      )}
    >
      {content}
    </div>
  );
});

export function WorkingIndicator({ hold, now }: { hold: SessionHold | null; now: number }) {
  return (
    <p className="flex items-center gap-1.5 text-meta text-muted wrap-anywhere">
      <Clock aria-hidden className="size-3.5 shrink-0" />
      {hold ? (
        <span>
          In the background: <Revealed text={hold.reason} /> until {messageTime(hold.until, now)}
        </span>
      ) : (
        "Running"
      )}
    </p>
  );
}
