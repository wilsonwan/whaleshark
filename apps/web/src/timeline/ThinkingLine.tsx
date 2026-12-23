import { Markdown } from "../markdown";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import { StepIcon, stepPanel, stepRow } from "./Step";
import type { Thinking } from "./model";

export function ThinkingLine({ item, expanded = false }: { item: Thinking; expanded?: boolean }) {
  const { open, trigger, panel } = useDisclosure(expanded);
  const name = item.streaming ? "Thinking" : item.text ? "Reasoning summary" : "Thought";

  const row = (
    <>
      <StepIcon kind="thinking" status={item.streaming ? "running" : "done"} />
      <span className="text-muted">{name}</span>
    </>
  );

  return (
    <article className="-mx-1.5 min-w-0">
      {item.text ? (
        <>
          <DisclosureButton {...trigger} arrow={false} aria-label={name} className={stepRow}>
            {row}
          </DisclosureButton>
          <div {...panel} className={stepPanel}>
            {open ? (
              <div data-thinking className="my-1 text-muted">
                <Markdown text={item.text} streaming={item.streaming} />
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <div className={stepRow}>
          <span className="sr-only">{name}</span>
          <span aria-hidden className="contents">
            {row}
          </span>
        </div>
      )}
    </article>
  );
}
