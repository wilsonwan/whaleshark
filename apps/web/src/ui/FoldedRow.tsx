import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "./classes";

/** The part of a row that opens its details, which have the id `controls`. */
export function FoldButton({
  expanded,
  controls,
  icon,
  onToggle,
  children,
}: {
  expanded: boolean;
  controls: string;
  icon: ReactNode;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={controls}
      className="flex min-h-9 min-w-40 flex-1 items-center gap-2 text-left"
      onClick={onToggle}
    >
      <ChevronRight
        aria-hidden
        className={cx("size-4 shrink-0 text-muted transition-transform", expanded && "rotate-90")}
      />
      {icon}
      <span className="flex min-w-0 flex-col wrap-anywhere">{children}</span>
    </button>
  );
}

/** One line of a definition list in the details of a row. */
export function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-36 shrink-0 text-muted">{term}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}
