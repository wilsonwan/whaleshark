import type { StartedSuggestion } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { createContext, useLayoutEffect, useState, type ReactNode } from "react";
import { lineButton } from "../missions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";

/** Who coordinates the project that the conversation is a thread of. */
export interface Coordinator {
  /** The id of its session on the computer of the project. */
  session: string;
  /** The id of the message that began the thread, once the beginning is loaded. */
  task: string | undefined;
  showChat: () => void;
}

/** Null in a conversation that is not one of a thread. */
export const CoordinatorContext = createContext<Coordinator | null>(null);

export const suggestionWords = ({ changed }: StartedSuggestion) =>
  `Started from a suggestion${changed ? " that you changed" : ""}`;

/** What the coordinator told the agent of a thread, in one line that opens. */
export function CoordinatorMessage({
  words,
  target,
  onShowChat,
  children,
}: {
  words: string;
  /** Whether the person asked to go to it. That opens it. */
  target: boolean;
  onShowChat: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(target);
  const keep = useKeepInPlace();
  useLayoutEffect(() => {
    if (target) setOpen(true);
  }, [target]);
  return (
    <article
      aria-label={words}
      className="group flex min-w-0 flex-col items-start gap-1 text-small text-muted"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => keep(() => setOpen(!open))}
        className={cx(lineButton, "max-w-full")}
      >
        <span className="min-w-0 truncate">{words}</span>
        <ChevronRight
          aria-hidden
          className={cx("size-3.5 shrink-0 transition-[rotate]", open && "rotate-90")}
        />
      </button>
      {open && (
        <div className="flex max-w-full min-w-0 flex-col items-start gap-2 border-l border-line pl-3">
          {children}
          <Button size="small" className="mt-1" onClick={onShowChat}>
            Show the chat
          </Button>
        </div>
      )}
    </article>
  );
}
