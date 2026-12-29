import { MessageSquare } from "lucide-react";
import { memo, useContext, type ReactNode } from "react";
import { plainText } from "../git";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { ChatThreadsContext, openerOf, useIsOpen, useThread } from "./chat-threads";
import { actWords, type ThreadNote } from "./thread-note";
import { ThreadSign } from "./ThreadSign";
import { cardWords, type Thread, threadWords } from "./threads";

/** Where the sentence stands that a line belongs to. */
export type CurveTo = "above" | "below";

const curves: Record<CurveTo, string> = {
  above:
    "-top-1 h-[18px] rounded-bl-[7px] border-b [[data-line]+[data-line]>&]:-top-[21px] [[data-line]+[data-line]>&]:h-[35px]",
  below: "top-3.5 -bottom-1 rounded-tl-[7px] border-t",
};

/** One line of the chat that is about threads. With a curve it belongs to a sentence. */
export function LineRow({
  curve,
  isIndented = curve !== undefined,
  children,
}: {
  curve?: CurveTo | undefined;
  /** Whether it has the place of a line with a curve. */
  isIndented?: boolean | undefined;
  children: ReactNode;
}) {
  return (
    <div
      data-line=""
      className={cx(
        "relative flex h-7 w-full min-w-0 items-center gap-0.5 text-small text-muted select-none",
        isIndented && "pl-[18px]",
      )}
    >
      {curve && (
        <span
          aria-hidden
          data-curve={curve}
          className={cx(
            "pointer-events-none absolute left-1 w-2.5 border-l border-line-strong",
            curves[curve],
          )}
        />
      )}
      {children}
    </div>
  );
}

export const lineButton =
  "-mx-1.5 flex h-7 min-w-0 items-center gap-2 rounded-row px-1.5 text-left transition-colors hover:bg-hover hover:text-primary";

export function Bubble() {
  return <MessageSquare aria-hidden className="size-3.5 shrink-0" />;
}

const spoken = (act: string, title: string, thread: Thread | null | undefined) =>
  [
    `${actWords(act)} ${plainText(title)}`,
    thread?.stopped && "Stopped",
    thread && threadWords(thread),
  ]
    .filter(Boolean)
    .join(", ");

/** A thread that the chat tells about, as it is now. A press opens it. */
export const ThreadButton = memo(function ThreadButton({
  note: { act, thread: mention },
}: {
  note: ThreadNote;
}) {
  const chat = useContext(ChatThreadsContext);
  const thread = useThread(mention.id);
  const isOpen = useIsOpen(mention.id);
  const isIdea = act === "suggested" && !thread?.session;
  const open = isIdea ? undefined : openerOf(chat, mention, thread);
  const title = thread?.title ?? mention.title;
  const content = (
    <>
      <Bubble />
      <span className="min-w-0 truncate">
        <bdi>
          <Revealed text={title} controls />
        </bdi>
      </span>
      {thread?.stopped && <span className="shrink-0">Stopped</span>}
      {thread && <ThreadSign {...thread} size="size-3.5" isTold />}
    </>
  );
  if (!open)
    return (
      <span className="flex min-w-0 items-center gap-2">
        <span className="sr-only">{actWords(act)} </span>
        {content}
      </span>
    );
  return (
    <button
      type="button"
      data-thread-line={mention.id}
      data-card={thread ? mention.id : undefined}
      aria-label={spoken(act, title, thread)}
      aria-description={thread ? cardWords(thread) : undefined}
      aria-current={isOpen ? "true" : undefined}
      onClick={open}
      className={cx(lineButton, isOpen && "text-primary")}
    >
      {content}
    </button>
  );
});
