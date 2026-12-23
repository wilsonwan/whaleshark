import { QuoteContext, selectedMessage } from "../composer/quote";
import { useScheduleLabel } from "../schedules/Links";
import { LimitStop } from "../usage";
import { OriginLine, useOrigin, useSource } from "../sessions";
import type { SessionHold } from "@whaleshark/protocol";
import { useDesktop } from "../connection";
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
import { Markdown } from "../markdown";
import { ReadAloudButton } from "../read-aloud";
import { cx } from "../ui/classes";
import {
  outcomeLabels,
  type AgentMessage,
  type PageItem,
  type TimelineItem,
  type TurnEnd,
  type TurnOutcome,
  type UserMessage,
} from "./model";
import { openAgentSettings } from "../agents/open";
import { AgentSwitchLine } from "./AgentSwitchLine";
import { useSessionAgent } from "./session-agent";
import { SignedOutEnd } from "./SignedOutEnd";
import { UntrustedEnd } from "./UntrustedEnd";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import { CompactionLine } from "./CompactionLine";
import { FileActivity } from "./EditCards";
import { fullTime, messageTime } from "./time";
import { RequestLine } from "./RequestLine";
import { SubagentLine } from "./SubagentLine";
import { ThinkingLine } from "./ThinkingLine";
import type { FileCall } from "./reader";
import { Working } from "./WorkLine";
import { ToolLine, type LineCall } from "./ToolLine";

function watchLabel(id?: string) {
  return id && /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2 ** 31 - 1
    ? "From watching #" + id
    : "From watching a pull request";
}

function UserMessageView({ item, now }: MessageProps<UserMessage>) {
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
      <div className="max-w-[85%] min-w-0 rounded-card rounded-br-mark bg-user-msg px-3.5 py-2.5">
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

interface MessageProps<Item> {
  item: Item;
  now: number;
}

function MessageMeta({ item, now }: MessageProps<UserMessage | AgentMessage>) {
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
    <div
      data-meta=""
      className={cx(
        "-mb-2 flex min-h-6 [@media(hover:hover)]:-mb-5 items-center gap-1.5 text-meta text-muted transition-opacity duration-(--motion-fast)",
        "group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 has-[[aria-pressed=true]]:opacity-100 has-[[role=alert]]:opacity-100 [@media(hover:hover)]:opacity-0",
      )}
    >
      <time dateTime={new Date(item.time).toISOString()} title={fullTime(item.time)}>
        {messageTime(item.time, now)}
      </time>
      {item.text && (
        <button
          type="button"
          title="Copy message"
          aria-label={status === "copied" ? "Copied" : "Copy message"}
          onClick={() => void copy()}
          className="rounded-mark p-1 hover:bg-hover hover:text-primary"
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
          className="rounded-mark p-1 hover:bg-hover hover:text-primary"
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

function AgentMessageView({ item, now }: MessageProps<AgentMessage>) {
  return (
    <article
      aria-label={item.author}
      data-item={item.id}
      className="group flex min-w-0 flex-col gap-1"
    >
      <div data-body data-quote-body className="conversation-text min-w-0">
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

function LimitEnd({ error, resetsAt }: { error: string; resetsAt: number | null }) {
  const { open, trigger, panel } = useDisclosure();
  return (
    <>
      <DisclosureButton
        {...trigger}
        className="-mx-1.5 flex min-h-7 w-fit max-w-full items-center gap-1.5 rounded-row px-1.5"
      >
        <LimitStop resetsAt={resetsAt} />
      </DisclosureButton>
      <p {...panel} className="text-small whitespace-pre-wrap text-muted wrap-anywhere">
        {open ? error : null}
      </p>
    </>
  );
}

function TurnEndView({ item }: { item: TurnEnd }) {
  const agent = useSessionAgent();
  const source = useSource();
  const limit = item.outcome === "failed" ? item.limit : undefined;
  const signedOut = item.outcome === "failed" && !limit ? item.signedOut : undefined;
  const untrusted = item.outcome === "failed" && item.untrusted;
  return (
    <article aria-label={outcomeLabels[item.outcome]} className="flex flex-col gap-1">
      {item.outcome === "failed" && limit ? (
        <LimitEnd error={item.error} {...limit} />
      ) : (
        <p className="flex items-center gap-1.5 text-meta text-muted [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]">
          <span aria-hidden className="inline-flex">
            {outcomeIcons[item.outcome]}
          </span>
          {outcomeLabels[item.outcome]}
        </p>
      )}
      {signedOut && <SignedOutEnd id={item.id} error={item.error ?? ""} {...signedOut} />}
      {item.outcome === "failed" && !limit && !signedOut ? (
        <p className="text-small whitespace-pre-wrap text-muted wrap-anywhere">{item.error}</p>
      ) : null}
      {untrusted && <UntrustedEnd id={item.id} />}
      {item.outcome === "failed" && !limit && !signedOut && !untrusted && agent ? (
        <button
          type="button"
          className="self-start text-small text-muted underline hover:text-primary"
          onClick={() => openAgentSettings(agent.id, source.machineId)}
        >
          Open {agent.name} in Settings
        </button>
      ) : null}
    </article>
  );
}

function VisualPlace({ item }: { item: PageItem }) {
  const { pages } = useDesktop();
  return (
    <div className={pages && !item.removed ? "conversation-wide" : undefined}>
      <VisualItem item={item} />
    </div>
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
  inWork = false,
  target = false,
  quiet = false,
  now,
}: {
  item: TimelineItem;
  header?: boolean;
  full?: boolean;
  reasoning?: boolean;
  /** Whether it follows a line closely, as a line after another does. */
  tight?: boolean;
  /** Whether it is one of the steps under a work line. */
  inWork?: boolean;
  /** Marked as the place the person asked to go to. */
  target?: boolean;
  /** Whether a failed step starts closed. */
  quiet?: boolean;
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
          <FileActivity calls={[item as FileCall]} full={full} quiet={quiet} />
        ) : (
          <ToolLine call={item as LineCall} full={full} quiet={quiet} />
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
      content = <VisualPlace item={item} />;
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
        inWork && "work-step",
        target && "outline-accent-border",
      )}
    >
      {content}
    </div>
  );
});

export function WorkingIndicator({
  hold,
  now,
  since,
}: {
  hold: SessionHold | null;
  now: number;
  /** When the turn started, in milliseconds since the epoch. */
  since: number | undefined;
}) {
  return (
    <p className="flex items-center gap-1.5 text-meta text-muted wrap-anywhere">
      <Clock aria-hidden className="size-3.5 shrink-0" />
      {hold ? (
        <span>
          In the background: <Revealed text={hold.reason} /> until {messageTime(hold.until, now)}
        </span>
      ) : (
        <Working since={since} />
      )}
    </p>
  );
}
