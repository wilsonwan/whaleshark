import { Lightbulb, Clock } from "lucide-react";
import { Markdown } from "../markdown/Markdown";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import type { Thinking } from "./model";

export function ThinkingLine({ item, expanded = false }: { item: Thinking; expanded?: boolean }) {
  const { open, trigger, panel } = useDisclosure(expanded);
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
  const rowClass = "flex h-7 w-full min-w-0 items-center gap-2 rounded-row px-1.5 text-ui";

  return (
    <article className="-mx-1.5 min-w-0">
      {item.text ? (
        <>
          <DisclosureButton {...trigger} aria-label={name} className={rowClass}>
            {row}
          </DisclosureButton>
          <div {...panel} className="px-1.5">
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
            <span className="size-3 shrink-0" />
            {row}
          </span>
        </div>
      )}
    </article>
  );
}
