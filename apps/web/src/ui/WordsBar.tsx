import { Button } from "@base-ui/react/button";
import { Volume2, Copy, MessageCircleQuestionMark, MessagesSquare } from "lucide-react";
import { type RefObject, useState } from "react";

const look =
  "flex min-h-7 items-center gap-1.5 rounded-row px-2.5 text-small whitespace-nowrap hover:bg-hover [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";

/** What can be done with selected words. The caller places it. */
export function WordsBar({
  ref,
  copy,
  read,
  ask,
  askAside,
}: {
  ref: RefObject<HTMLDivElement | null>;
  /** Rejects when the words could not be copied. */
  copy: () => Promise<void>;
  read?: (() => void) | undefined;
  ask: (() => void) | null | undefined;
  /** Asks in the side chat of the session. */
  askAside?: (() => void) | null | undefined;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label="Selected words"
      onMouseDown={(event) => event.preventDefault()}
      className="floating-layer absolute z-20 flex max-w-full flex-wrap items-center gap-0.5 rounded-card p-1 select-none"
    >
      <Button className={look} onClick={() => void copy().catch(() => setFailed(true))}>
        <Copy aria-hidden />
        {failed ? <span role="alert">Could not copy</span> : "Copy"}
      </Button>
      {read && (
        <Button className={look} onClick={read}>
          <Volume2 aria-hidden />
          Read from here
        </Button>
      )}
      {ask && (
        <Button className={`${look} text-accent`} onClick={ask}>
          <MessageCircleQuestionMark aria-hidden />
          Ask about this
        </Button>
      )}
      {askAside && (
        <Button className={`${look} text-accent`} onClick={askAside}>
          <MessagesSquare aria-hidden />
          Ask in side chat
        </Button>
      )}
    </div>
  );
}
