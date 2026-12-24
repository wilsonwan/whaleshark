import { CircleCheck, CircleDashed, CircleX, Clock } from "lucide-react";
import type { LinkedPullRequest } from "./source";

const checkIcons = {
  failed: <CircleX className="text-error" />,
  passed: <CircleCheck className="text-done" />,
  pending: <Clock className="text-muted" />,
  none: <CircleDashed className="text-muted" />,
};

/** How the checks of a pull request stand, in one line. */
export function ChecksLabel({ checks }: { checks: LinkedPullRequest["checks"] }) {
  const {
    summary,
    counts: { passed, failed, pending, skipped },
  } = checks;
  const total = passed + failed + pending + skipped;
  const words = {
    none: "No checks",
    pending: `Checks running: ${pending} of ${total}`,
    passed: skipped
      ? `${passed} of ${total} checks passed`
      : passed === 1
        ? "1 check passed"
        : `All ${passed} checks passed`,
    failed: `${failed} of ${total} checks failed`,
  };
  return (
    <span className="inline-flex items-center gap-1 [&_svg]:size-3.5">
      {checkIcons[summary]}
      {words[summary]}
      {skipped ? `, ${skipped} skipped` : null}
    </span>
  );
}
