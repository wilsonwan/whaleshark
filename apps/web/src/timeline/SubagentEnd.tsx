import { Elapsed } from "./Jobs";
import type { SubagentItem } from "./model";
import { formatDuration } from "./tools";

export const statusLooks = {
  running: { icon: "running", words: "Running" },
  done: { icon: "done", words: "Done" },
  failed: { icon: "failed", words: "Failed" },
  stopped: { icon: "cancelled", words: "Stopped" },
} as const;

export function LineEnd({ item: { status, duration, time } }: { item: SubagentItem }) {
  const { words } = statusLooks[status];
  return (
    <span className="flex shrink-0 items-center gap-2 text-muted" title={words}>
      <span
        className={
          status === "failed" ? "text-error" : status === "stopped" ? undefined : "sr-only"
        }
      >
        {words}
      </span>
      {status === "running" ? (
        <Elapsed start={time} />
      ) : (
        duration !== null && <span>{formatDuration(duration)}</span>
      )}
    </span>
  );
}
