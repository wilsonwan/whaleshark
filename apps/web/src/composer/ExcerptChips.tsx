import { MessageSquare, PenLine, Quote, SquareTerminal, X } from "lucide-react";
import { useState } from "react";
import { showAnswer } from "../sessions";
import { Popover } from "../ui/Popover";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import type { Draft } from "./drafts";
import { canHaveComment, commentOf, type Excerpt, type ExcerptKind } from "./excerpts";
import { QuoteComment } from "./QuoteComment";

const icons: Record<ExcerptKind, typeof Quote> = {
  quote: Quote,
  cited: Quote,
  comments: MessageSquare,
  terminal: SquareTerminal,
};

function Words({ excerpt }: { excerpt: Excerpt }) {
  const comment = commentOf(excerpt);
  if (comment !== undefined)
    return (
      <>
        <span className="sr-only">Comment: </span>
        <Revealed text={comment} />
        <span className="text-muted">
          {" "}
          · <Revealed text={excerpt.text} />
        </span>
      </>
    );
  return (
    <>
      {excerpt.kind === "cited" && (
        <span className="text-muted">
          <Revealed text={excerpt.source} /> ·{" "}
        </span>
      )}
      <Revealed text={excerpt.text} />
    </>
  );
}

function Comments({ excerpt, look }: { excerpt: Excerpt; look: string }) {
  const [opened, setOpened] = useState(false);
  return (
    <Popover
      label="Comments"
      size="large"
      align="start"
      open={opened}
      onOpenChange={setOpened}
      trigger={
        <button type="button" aria-label={`Review ${excerpt.source}`} className={look}>
          <Words excerpt={excerpt} />
        </button>
      }
    >
      <div className="whitespace-pre-wrap wrap-anywhere select-text">
        <Revealed text={excerpt.text} />
      </div>
    </Popover>
  );
}

export function ExcerptChips({
  box,
  session,
  conversation,
  excerpts,
  remove,
  disabled,
}: {
  box: Draft;
  /** The session whose box it is. */
  session: string;
  /** The conversation that the answers are in. */
  conversation: string | undefined;
  excerpts: readonly Excerpt[];
  remove: (excerpt: Excerpt) => void;
  disabled?: boolean;
}) {
  const [changed, setChanged] = useState<{ label: Excerpt; chip: Element } | null>(null);
  return (
    <>
      {excerpts.length > 0 && (
        <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
          {excerpts.map((excerpt, index) => {
            const Icon = icons[excerpt.kind];
            const { place } = excerpt;
            const look = "max-w-96 min-w-0 truncate";
            return (
              <span
                key={index}
                role="group"
                aria-label={`Words from ${excerpt.source}`}
                className="inline-flex min-h-7 max-w-full min-w-0 items-center gap-1.5 rounded-row border border-line bg-fill-strong pl-2 text-small"
              >
                <Icon aria-hidden className="size-3.5 shrink-0 text-muted" />
                {excerpt.kind === "comments" ? (
                  <Comments excerpt={excerpt} look={look} />
                ) : place && conversation !== undefined ? (
                  <button
                    type="button"
                    title="Go to answer"
                    className={look}
                    onClick={() => showAnswer(conversation, place.seq, place.item)}
                  >
                    <Words excerpt={excerpt} />
                  </button>
                ) : (
                  <span className={look}>
                    <Words excerpt={excerpt} />
                  </span>
                )}
                {canHaveComment(excerpt) && (
                  <IconButton
                    label={
                      commentOf(excerpt) === undefined ? "Write a comment" : "Change the comment"
                    }
                    icon={<PenLine />}
                    disabled={disabled}
                    onClick={(event) => {
                      const chip = event.currentTarget.closest('[role="group"]');
                      if (chip) setChanged({ label: excerpt, chip });
                    }}
                  />
                )}
                <IconButton
                  label="Remove these words"
                  icon={<X />}
                  disabled={disabled}
                  onClick={() => remove(excerpt)}
                />
              </span>
            );
          })}
        </div>
      )}
      {changed && (
        <QuoteComment
          asked={{ box, session, label: changed.label, added: false }}
          anchor={changed.chip}
          place={changed.chip}
          close={() => setChanged(null)}
        />
      )}
    </>
  );
}
