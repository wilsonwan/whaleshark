import { withThreadTitles, type MissionNews } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Bubble, lineButton, LineRow, ThreadButton, type ThreadNote } from "../missions";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { useKeepInPlace } from "../ui/keep-in-place";
import { newsWords, threadCount } from "./news";

export function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronRight
      aria-hidden
      className={cx("size-3.5 shrink-0 transition-[rotate]", open && "rotate-90")}
    />
  );
}

/** Two bubbles and how many threads they stand for. */
export function SeveralThreads({ words }: { words: string }) {
  return (
    <>
      <span aria-hidden className="flex shrink-0 gap-0.5">
        <Bubble />
        <Bubble />
      </span>
      <span className="min-w-0 truncate">{words}</span>
    </>
  );
}

const noNotes: readonly ThreadNote[] = [];

/** What a coordinator was told, in one line that opens. */
export function NewsLine({
  news,
  notes = noNotes,
  leads,
  isMore = false,
  children,
}: {
  news: MissionNews;
  /** The threads that it is about, each once. */
  notes?: readonly ThreadNote[];
  /** Whether it is the line above the sentence that comes next. */
  leads?: boolean | undefined;
  /** Whether it may be about more threads than it names. */
  isMore?: boolean;
  children: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const keep = useKeepInPlace();
  const words = newsWords(news, isMore);
  const isOne = leads && notes.length === 1;
  return (
    <>
      <LineRow curve={leads && !open ? "below" : undefined} isIndented={leads}>
        {isOne && <ThreadButton key="thread" note={notes[0]!} />}
        <button
          key="toggle"
          type="button"
          aria-expanded={open}
          aria-label={isOne ? "What was reported" : undefined}
          title={leads ? words : undefined}
          data-news=""
          onClick={() => keep(() => setOpen(!open))}
          className={
            isOne
              ? "ml-1 grid size-6 shrink-0 place-items-center rounded-row hover:bg-hover hover:text-primary"
              : lineButton
          }
        >
          {isOne ? null : leads ? (
            <SeveralThreads words={threadCount(notes.length, isMore)} />
          ) : (
            <span className="min-w-0 truncate">{words}</span>
          )}
          <Chevron open={open} />
        </button>
      </LineRow>
      {open && (
        <div className={cx("flex min-w-0 flex-col gap-3", leads && "pb-3")}>
          {notes.length > 1 && (
            <div className="flex min-w-0 flex-col">
              {notes.map((note) => (
                <LineRow key={note.thread.id} isIndented={leads}>
                  <ThreadButton note={note} />
                </LineRow>
              ))}
            </div>
          )}
          {children()}
        </div>
      )}
    </>
  );
}

/** What the sessions reported, as the coordinator got it. */
export function NewsText({ text }: { text: string }) {
  return (
    <p className="border-l border-line pl-3 text-small whitespace-pre-wrap text-muted wrap-anywhere">
      <Revealed text={withThreadTitles(text)} controls />
    </p>
  );
}
