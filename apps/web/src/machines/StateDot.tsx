import { toneDot, type ConnectionTone } from "../connection/status";
import { cx } from "../ui/classes";

/** The dot in the colour of a state. It never stands alone: the state is always in words too. */
export function StateDot({ tone, className }: { tone: ConnectionTone; className?: string }) {
  return (
    <span aria-hidden className={cx("size-2 shrink-0 rounded-full", toneDot[tone], className)} />
  );
}
