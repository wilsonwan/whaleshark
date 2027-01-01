import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";

function WayButton({
  name,
  description,
  onClick,
  children,
}: {
  name: string;
  description?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={name}
      aria-label={name}
      aria-description={description}
      className="timeline-jump floating-layer relative flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-small whitespace-nowrap text-primary hover:bg-hover active:bg-accent-soft motion-safe:active:scale-[0.97] [&_svg]:size-3.5 [&_svg]:stroke-[1.75]"
    >
      {children}
      <span data-label>{name}</span>
    </button>
  );
}

/** The ways to what is out of view: the own message above it, and the end. Null leaves one out. */
export function WayButtons({
  toMessage,
  toEnd,
  fresh,
  finding,
}: {
  toMessage: (() => void) | null;
  toEnd: (() => void) | null;
  /** Whether something new stands below the view. */
  fresh: boolean;
  finding: boolean;
}) {
  if (!toMessage && !toEnd) return null;
  return (
    <div
      className={`absolute ${finding ? "bottom-4" : "top-2"} right-4 z-10 flex gap-1.5 @min-[960px]:top-auto @min-[960px]:right-auto @min-[960px]:bottom-4 @min-[960px]:left-[calc(50%+366px)] @min-[960px]:flex-col @min-[960px]:items-start @min-[1340px]:left-[calc(50%+446px)]`}
    >
      {toMessage && (
        <WayButton name="Your message" onClick={toMessage}>
          <ArrowUp aria-hidden />
        </WayButton>
      )}
      {toEnd && (
        <WayButton
          name="Jump to latest"
          description={fresh ? "New activity below" : undefined}
          onClick={toEnd}
        >
          <ArrowDown aria-hidden />
          {fresh ? (
            <span
              data-new
              aria-hidden
              className="absolute -top-0.5 right-1 size-2 rounded-full bg-working ring-2 ring-elevated"
            />
          ) : null}
        </WayButton>
      )}
    </div>
  );
}
