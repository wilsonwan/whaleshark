import {
  Archive,
  Circle,
  CircleAlert,
  CircleDashed,
  Eye,
  GitMerge,
  GitPullRequest,
  LoaderCircle,
} from "lucide-react";
import type { ComponentProps } from "react";
import { cx } from "../ui/classes";
import { linkColors } from "../ui/github";
import { threadWords, type Thread, type ThreadState } from "./threads";

function HalfCircle(props: ComponentProps<"svg">) {
  return (
    <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a10 10 0 0 1 0 20z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function FilledTick(props: ComponentProps<"svg">) {
  return (
    <svg {...props} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd">
      <path d="M12 1a11 11 0 1 0 0 22 11 11 0 0 0 0-22m5.7 8.7-6.6 6.6a1 1 0 0 1-1.4 0l-3.4-3.4a1 1 0 0 1 1.4-1.4l2.7 2.7 5.9-5.9a1 1 0 0 1 1.4 1.4" />
    </svg>
  );
}

const turning = [LoaderCircle, "text-working motion-safe:animate-spin"] as const;

const signs = {
  waiting: [HalfCircle, "text-highlight-icon"],
  review: [GitPullRequest, linkColors.open],
  working: turning,
  queued: turning,
  landing: [GitMerge, linkColors.merged],
  idle: [CircleDashed, "text-muted"],
  suggested: [Circle, "text-muted"],
  resolved: [FilledTick, "text-muted"],
  archived: [Archive, "text-muted"],
  looks: [Eye, linkColors.open],
  failed: [CircleAlert, "text-error"],
} as const satisfies Record<ThreadState | "looks" | "failed", unknown>;

/** How a thread stands, as a form of its own for each state. Its words show on hover. */
export function ThreadSign({
  size = "size-4",
  isTold = false,
  ...thread
}: Pick<Thread, "state" | "failed" | "looks"> & {
  size?: string;
  /** Whether a card says the same words on hover. */
  isTold?: boolean;
}) {
  const sign = thread.failed ? "failed" : thread.looks ? "looks" : thread.state;
  const [Icon, look] = signs[sign];
  return (
    <span
      aria-hidden
      title={isTold ? undefined : threadWords(thread)}
      data-sign={sign}
      className="flex shrink-0"
    >
      <Icon className={cx(size, "stroke-2", look)} />
    </span>
  );
}
