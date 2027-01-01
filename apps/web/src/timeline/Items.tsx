import { QuickReply } from "../sessions";
import { ShowAgentPage } from "../browser";
import { useScheduleLabel } from "../schedules/Links";
import { OriginLine, useOrigin } from "../sessions";
import { withThreadTitles, type SessionHold } from "@whaleshark/protocol";
import { useDesktop } from "../connection";
import { BuildCard } from "../devices";
import { Revealed } from "../ui/Revealed";
import { VisualItem } from "../pages/VisualItem";
import { notesIn, ProofCard, SentNotes } from "../proofs";
import { ReplyText, SentFiles, ThreadLinks } from "../pictures";
import {
  CircleAlert,
  CirclePause,
  CircleStop,
  Info,
  Clock,
  Check,
  Copy,
  Reply,
  BookBookmark,
} from "lucide-react";
import { memo, useContext, useState, useEffect, type ReactElement, type ReactNode } from "react";
import { PlainText } from "../markdown";
import { SentParts } from "./SentParts";
import { MessageMenu } from "../going-back";
import { ReadAloudButton, registerAnswer } from "../read-aloud";
import { cx } from "../ui/classes";
import {
  outcomeLabel,
  type AgentMessage,
  type PageItem,
  type ThreadsItem,
  type TimelineItem,
  type TurnEnd,
  type TurnOutcome,
  type UserMessage,
} from "./model";
import { PassedOn } from "./PassedOn";
import { FailedEnd, LimitEnd } from "./FailedEnd";
import { offerPrompt, sourceOf } from "../composer";
import { FirstThreads, RulesLine, SuggestedPlace, type ThreadNote } from "../missions";
import { MoveLine } from "../session-move";
import { AgentSwitchLine } from "./AgentSwitchLine";
import { AskContext, QuoteAction } from "./selection";
import { useSessionAgent } from "./session-agent";
import { SignedOutEnd } from "./SignedOutEnd";
import { UntrustedEnd } from "./UntrustedEnd";
import { NewsLine, NewsText } from "./NewsLine";
import { isSuggested, notesOf } from "./thread-notes";
import { LineAbove, ThreadLines } from "./ThreadLines";
import { CompactionLine } from "./CompactionLine";
import { CoordinatorContext, CoordinatorMessage, suggestionWords } from "./CoordinatorMessage";
import { FileActivity } from "./EditCards";
import { fullTime, messageTime } from "./time";
import { RequestLine } from "./RequestLine";
import { SubagentLine } from "./SubagentLine";
import { ThinkingLine } from "./ThinkingLine";
import type { FileCall } from "./reader";
import { Working } from "./WorkLine";
import { McpApp } from "../pages";
import { ToolLine, type LineCall } from "./ToolLine";

function watchLabel(id?: string) {
  return id && /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2 ** 31 - 1
    ? "From watching #" + id
    : "From watching a pull request";
}

function SentMessage({ item }: { item: UserMessage }) {
  const action = useContext(QuoteAction);
  const { text, quotes, names } = item;
  const named = { names, ThreadLink: useContext(ThreadLinks)?.Link };
  const parts: (string | ReactElement)[] = [];
  let start = 0;
  for (const link of quotes ?? []) {
    const go = link.seq < item.seq && action(link);
    if (
      !go ||
      link.start < start ||
      link.end <= link.start ||
      link.end > text.length ||
      !text.startsWith("> ", link.start)
    )
      continue;
    const words = text.slice(link.start, link.end).replace(/^> /gm, "");
    parts.push(
      text.slice(start, link.start),
      <button
        key={link.start}
        type="button"
        title="Go to answer"
        onClick={go}
        className="border-l-2 border-line-strong pl-3 text-left whitespace-pre-wrap text-muted hover:border-current hover:text-primary"
      >
        {words}
      </button>,
    );
    start = link.end;
  }
  return <SentParts parts={[...parts, text.slice(start)]} {...named} />;
}

function UserMessageView({ item, now, target }: MessageProps<UserMessage> & { target: boolean }) {
  const coordinator = useContext(CoordinatorContext);
  const sender = useOrigin(item.forwarded ? null : item.from?.session);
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
  if (
    coordinator &&
    !item.automatic &&
    !item.forwarded &&
    item.from?.session === coordinator.session
  )
    return (
      <CoordinatorMessage
        words={
          item.suggestion
            ? suggestionWords(item.suggestion)
            : item.id === coordinator.task
              ? "Task from the coordinator"
              : "From the coordinator"
        }
        target={target}
        onShowChat={coordinator.showChat}
      >
        <p data-quote-body="" className="max-w-full whitespace-pre-wrap text-primary wrap-anywhere">
          <PlainText text={withThreadTitles(item.text)} />
        </p>
        {item.attachments && <SentFiles item={item.id} files={item.attachments} />}
        <QuickReply message={item.id} />
        <MessageMeta item={item} now={now} isStill />
      </CoordinatorMessage>
    );
  const notes = notesIn(item.text);
  return (
    <article
      aria-label={automatic ?? (sender ? `Message from ${sender.name}` : "You")}
      className="group/message flex flex-col items-end gap-1"
    >
      <div className="max-w-[85%] min-w-0 rounded-card rounded-br-mark bg-user-msg px-3.5 py-2.5">
        {automatic && (
          <p className="text-meta text-muted">{scheduled ? schedule.line : automatic}</p>
        )}
        {sender && <OriginLine label="From" origin={sender} />}
        <div data-quote-body="">
          {sender ? (
            <p className="whitespace-pre-wrap wrap-anywhere">
              <PlainText text={withThreadTitles(item.text)} />
            </p>
          ) : notes ? (
            <SentNotes sent={notes} />
          ) : (
            item.text && <SentMessage item={item} />
          )}
        </div>
        {item.attachments && <SentFiles item={item.id} files={item.attachments} />}
      </div>
      {item.forwarded && <PassedOn forwarded={item.forwarded} />}
      <QuickReply message={item.id} />
      <MessageMeta item={item} now={now} />
    </article>
  );
}

interface MessageProps<Item> {
  item: Item;
  now: number;
}

function MessageMeta({
  item,
  now,
  isStill = false,
}: MessageProps<UserMessage | AgentMessage> & {
  /** Whether it shows without the pointer on the message. */
  isStill?: boolean;
}) {
  const ask = useContext(AskContext);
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
        "flex min-h-6 items-center gap-1.5 text-meta text-muted transition-opacity duration-(--motion-fast)",
        !isStill && "-mb-2 [@media(hover:hover)]:-mb-5",
        !isStill &&
          "group-hover/message:opacity-100 group-has-[:focus-visible]/message:opacity-100 has-[[aria-pressed=true]]:opacity-100 has-[[role=alert]]:opacity-100 has-[[data-popup-open]]:opacity-100 [@media(hover:hover)]:opacity-0",
      )}
    >
      {item.time > 0 && (
        <time dateTime={new Date(item.time).toISOString()} title={fullTime(item.time)}>
          {messageTime(item.time, now)}
        </time>
      )}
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
      {ask && item.text && (
        <button
          type="button"
          title="Quote reply"
          aria-label="Quote reply"
          className="rounded-mark p-1 hover:bg-hover hover:text-primary"
          onClick={(event) =>
            ask({
              kind: "quote",
              source: sourceOf(event.currentTarget),
              text: item.text,
              ...(item.kind === "agent" && { place: { item: item.id, seq: item.seq } }),
            })
          }
        >
          <Reply className="size-3.5" />
        </button>
      )}
      {item.kind === "user" && !item.automatic && !item.from && item.text && (
        <button
          type="button"
          title="Save as prompt"
          aria-label="Save as prompt"
          className="rounded-mark p-1 hover:bg-hover hover:text-primary"
          onClick={(event) => offerPrompt({ text: item.text, opener: event.currentTarget })}
        >
          <BookBookmark className="size-3.5" />
        </button>
      )}
      {item.kind === "user" && !item.from && !item.automatic && (
        <MessageMenu message={item} onCopy={() => void copy()} />
      )}
      {status === "failed" && <span role="alert">Could not copy</span>}
    </div>
  );
}

function AgentMessageView({
  item,
  now,
  closing,
  children,
}: MessageProps<AgentMessage> & { closing: boolean; children?: ReactNode }) {
  const agent = useSessionAgent();
  return (
    <article
      aria-label={agent?.replyName?.(item) ?? item.author}
      data-item={item.id}
      data-answer={item.seq}
      ref={(node) => {
        if (node && !item.streaming) return registerAnswer(node, item.text);
      }}
      className="group/message flex min-w-0 flex-col gap-1"
    >
      <div data-body data-quote-body="" className="conversation-text min-w-0">
        <ReplyText item={item.id} text={item.text} streaming={item.streaming} />
      </div>
      {children}
      {closing && <MessageMeta item={item} now={now} />}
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
    <article aria-label={outcomeLabel(item)} className="flex flex-col gap-1">
      {item.outcome === "failed" ? <FailedView item={item} /> : <EndLabel item={item} />}
    </article>
  );
}

function FailedView({ item }: { item: Extract<TurnEnd, { outcome: "failed" }> }) {
  const { id, error, limit, signedOut, untrusted, why } = item;
  if (limit) return <LimitEnd id={id} error={error} {...limit} />;
  if (!signedOut && !untrusted) return <FailedEnd id={id} error={error} why={why} />;
  return (
    <>
      <EndLabel item={item} />
      {signedOut ? (
        <SignedOutEnd id={id} error={error} {...signedOut} />
      ) : (
        <p className="text-small whitespace-pre-wrap text-muted wrap-anywhere">{error}</p>
      )}
      {untrusted && <UntrustedEnd id={id} />}
    </>
  );
}

function EndLabel({ item }: { item: TurnEnd }) {
  return (
    <p className="flex items-center gap-1.5 text-meta text-muted [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]">
      <span aria-hidden className="inline-flex">
        {outcomeIcons[item.outcome]}
      </span>
      {outcomeLabel(item)}
    </p>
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
  appOnly = false,
  target = false,
  quiet = false,
  closing = false,
  above,
  below,
  suggested,
  firstSince = null,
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
  /** Whether the tool line stands with the steps, leaving just its interactive card here. */
  appOnly?: boolean;
  /** Marked as the place the person asked to go to. */
  target?: boolean;
  /** Whether a failed step starts closed. */
  quiet?: boolean;
  /** Whether it is the last part of an answer. */
  closing?: boolean;
  /** The threads that a message is about. */
  above?: readonly ThreadNote[] | undefined;
  /** The threads that were started with a message. */
  below?: readonly ThreadNote[] | undefined;
  /** The cards with threads that were suggested with a message. */
  suggested?: readonly ThreadsItem[] | undefined;
  /**
   * When the person wrote last, in milliseconds since the epoch, where the first threads of a
   * project may stand here. Null elsewhere.
   */
  firstSince?: number | null;
  /** The time the view opened, which decides how times read. */
  now: number;
}) {
  let content: ReactNode;
  const afterLines = firstSince !== null && <FirstThreads since={firstSince} />;
  switch (item.kind) {
    case "user":
      content = item.news ? (
        <NewsLine news={item.news}>{() => <NewsText text={item.text} />}</NewsLine>
      ) : (
        <UserMessageView item={item} now={now} target={target} />
      );
      break;
    case "agent":
      content = (
        <>
          {above && <LineAbove notes={above} />}
          <AgentMessageView item={item} now={now} closing={closing}>
            {below && (
              <div>
                <ThreadLines notes={below} curve="above" />
                {afterLines}
              </div>
            )}
            {suggested?.map((card) => (
              <div key={card.id} className="py-1.5">
                <SuggestedPlace item={card} />
              </div>
            ))}
          </AgentMessageView>
        </>
      );
      break;
    case "turn-end":
      content = <TurnEndView item={item} />;
      break;
    case "tool":
      content =
        item.tool.kind === "edit" ? (
          <FileActivity calls={[item as FileCall]} full={full} quiet={quiet} />
        ) : (
          <>
            {!appOnly && <ToolLine call={item as LineCall} full={full} quiet={quiet} />}
            {!inWork && item.tool.kind === "other" && item.tool.app && (
              <McpApp key={item.tool.app} app={item.tool.app} name={item.tool.name} />
            )}
          </>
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
    case "session-move":
      content = <MoveLine item={item} />;
      break;
    case "agent-switch":
      content = <AgentSwitchLine item={item} />;
      break;
    case "notice":
      content = item.rules ? (
        <RulesLine rules={item.rules} />
      ) : (
        <div
          role="note"
          aria-label="Session notice"
          className="min-w-0 rounded-row border-l-2 border-line-strong bg-fill px-3 py-2 [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere"
        >
          <ReplyText item={item.id} text={item.text} reveal />
          {item.browserPage && <ShowAgentPage page={item.browserPage} />}
        </div>
      );
      break;
    case "page":
      content = <VisualPlace item={item} />;
      break;
    case "build":
      content = <BuildCard item={item} time={messageTime(item.time, now)} />;
      break;
    case "proof":
      content = <ProofCard item={item} />;
      break;
    case "threads":
      content = isSuggested(item) ? (
        <SuggestedPlace item={item} />
      ) : (
        <>
          <ThreadLines notes={notesOf(item)} />
          {afterLines}
        </>
      );
      break;
    case "unknown":
      content = <UnknownLine />;
      break;
  }
  return (
    <div
      data-seq={item.seq}
      data-target={target ? "" : undefined}
      data-loose={item.kind === "threads" ? (isSuggested(item) ? "card" : "line") : undefined}
      className={cx(
        "min-w-0 rounded-card outline-2 outline-offset-4 transition-[outline-color] duration-(--motion-panel)",
        tight && "-mt-[12px]",
        item.kind === "threads" && !isSuggested(item) && "[[data-loose=line]+&]:-mt-[16px]",
        inWork && "work-step",
        target ? "outline-accent-border" : "outline-transparent",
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
