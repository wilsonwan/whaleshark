import { ArrowDown, ArrowUp, Hand } from "lucide-react";
import { questionAsked, type RequestDetails } from "../requests";
import { sentenceOf, type Session } from "../sessions";
import { Revealed } from "../ui/Revealed";

/** Says what the session waits for while its request is out of view, and goes to it. */
export function RequestButton({
  session,
  details,
  way,
  onClick,
}: {
  session: Session;
  details: RequestDetails | undefined;
  way: "up" | "down";
  onClick: () => void;
}) {
  const question = details && questionAsked(details, session.agentName);
  const Arrow = way === "up" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-description="Shows the request"
      className="floating-layer absolute bottom-2 left-1/2 group-has-data-background:bottom-12 z-10 flex h-8.5 max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-2 rounded-full px-3.5 text-small font-medium hover:bg-hover"
    >
      <Hand aria-hidden className="size-4 shrink-0 stroke-[1.75] text-appr-badge-fg" />
      <span className="min-w-0 truncate">
        <Revealed text={question || sentenceOf(session).text} />
      </span>
      <Arrow aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
    </button>
  );
}
