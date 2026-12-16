import { Lightbulb, Clock } from "lucide-react";
import { useId, useState } from "react";
import { Markdown } from "../markdown/Markdown";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";
import type { Thinking } from "./model";

export function ThinkingLine({ item, expanded = false }: { item: Thinking; expanded?: boolean }) {
  const [open, setOpen] = useState(expanded);
  const keepInPlace = useKeepInPlace();
  const id = useId();
  const name = item.streaming ? "Thinking" : item.text ? "Reasoning summary" : "Thought";

  const row = (
    <>
      <span
        aria-hidden
        className="inline-flex shrink-0 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[2]"
      >
        {item.streaming ? (
          <Clock data-status="running" className="text-muted" />
        ) : (
          <Lightbulb className="text-muted" />
        )}
      </span>
      <span className="text-muted">{name}</span>
    </>
  );
  const rowClass = "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-ui";

  return (
    <article className="-mx-1.5 min-w-0">
      {item.text ? (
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
              <div data-thinking className="mt-1 border-l-2 border-line pl-3 text-muted">
                <Markdown text={item.text} streaming={item.streaming} />
              </div>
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
