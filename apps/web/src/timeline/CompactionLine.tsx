import { Shrink } from "lucide-react";
import { useId, useState } from "react";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { cut } from "../ui/cut";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import type { Compaction, CompactionStatus } from "./model";
import { StatusIcon } from "./ToolLine";

/** Most of a failed compaction's error that is drawn. */
export const errorLimit = 2000;

const words: Record<CompactionStatus, string> = {
  running: "Compacting the conversation",
  done: "Compacted the conversation",
  failed: "Compaction failed",
  cancelled: "Compaction cancelled",
};

/** "84,000 → 12,000 tokens", when the agent reported both figures. */
export function tokensChange(item: Compaction): string | null {
  if (item.status !== "done" || item.tokensBefore === null || item.tokensAfter === null) {
    return null;
  }
  return `${count(item.tokensBefore)} → ${count(item.tokensAfter)} tokens`;
}

function Icon({ status }: { status: CompactionStatus }) {
  if (status !== "done") return <StatusIcon status={status === "running" ? "running" : status} />;
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 text-muted [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[2]"
    >
      <Shrink data-status="done" />
    </span>
  );
}

/**
  A compaction of the conversation as one line, like a tool line. A failed one is a disclosure
  button that opens to its error. Nothing is announced for it.
*/
export function CompactionLine({ item }: { item: Compaction }) {
  const [open, setOpen] = useState(false);
  const keepInPlace = useKeepInPlace();
  const id = useId();
  const text = `${words[item.status]}${item.automatic ? " automatically" : ""}`;
  const change = tokensChange(item);
  const name = change ? `${text}, ${change}` : text;

  const row = (
    <>
      <Icon status={item.status} />
      <span data-words className="min-w-0 flex-1 truncate text-muted">
        {text}
      </span>
      {change ? (
        <span data-tokens className="shrink-0 text-small text-muted">
          {change}
        </span>
      ) : null}
    </>
  );
  const rowClass = "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-ui";

  return (
    <article className="-mx-1.5 min-w-0">
      {item.status === "failed" ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={name}
            onClick={() => keepInPlace(() => setOpen((value) => !value))}
            className={cx(rowClass, "text-left hover:bg-hover")}
          >
            {row}
          </button>
          <div id={id} hidden={!open} className="px-1.5">
            {open ? (
              <p className="mt-1 text-small whitespace-pre-wrap text-muted wrap-anywhere">
                <Revealed text={cut(item.error, errorLimit)} />
              </p>
            ) : null}
          </div>
        </>
      ) : (
        <div className={rowClass}>
          <span className="sr-only">{name}</span>
          <span aria-hidden className="contents">
            {row}
          </span>
        </div>
      )}
    </article>
  );
}
