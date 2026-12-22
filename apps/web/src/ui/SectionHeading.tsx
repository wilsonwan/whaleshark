import type { ReactNode } from "react";
import { cx } from "./classes";

export function SectionHeading({
  id,
  level = 2,
  end,
  className,
  children,
}: {
  id?: string;
  /** The heading's place in the page's outline. It does not change the look. */
  level?: 2 | 3 | 4;
  /** Shown at the end of the line, such as a count or a button. */
  end?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const Heading = `h${level}` as const;
  return (
    <div
      className={cx(
        "flex min-h-7 min-w-0 items-center gap-2 px-2.5 text-small text-muted",
        className,
      )}
    >
      <Heading id={id} className="min-w-0 flex-1 truncate">
        {children}
      </Heading>
      {end ? <div className="flex shrink-0 items-center gap-1">{end}</div> : null}
    </div>
  );
}
