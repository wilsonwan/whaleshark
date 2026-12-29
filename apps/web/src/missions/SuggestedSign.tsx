import { Check, CornerDownLeft, LoaderCircle } from "lucide-react";
import { cx } from "../ui/classes";
import type { Standing } from "./suggested";
import { ThreadSign } from "./ThreadSign";

const turning = [LoaderCircle, "text-working motion-safe:animate-spin"] as const;
const enter = [CornerDownLeft, "text-muted"] as const;

const signs = {
  started: [Check, "text-muted"],
  starting: turning,
  waiting: turning,
  failed: enter,
  open: enter,
} as const satisfies Partial<Record<Standing, unknown>>;

const isKnown = (standing: Standing): standing is keyof typeof signs =>
  Object.hasOwn(signs, standing);

/** Shows what a press on a suggestion does, or that it starts or has started. */
export function SuggestedSign({ standing }: { standing: Standing }) {
  if (standing === "resolved") return <ThreadSign state="resolved" failed={false} looks={false} />;
  if (!isKnown(standing)) return null;
  const [Icon, look] = signs[standing];
  return (
    <span aria-hidden data-sign={standing} className="flex shrink-0">
      <Icon className={cx("size-4 stroke-[1.75]", look)} />
    </span>
  );
}
