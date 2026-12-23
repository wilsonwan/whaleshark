import { useLayoutEffect, useRef } from "react";
import { Revealed } from "../ui/Revealed";
import { ScrollArea } from "../ui/ScrollArea";

export function Output({ text }: { text: string }) {
  const content = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const viewport = content.current?.closest<HTMLElement>('[role="region"]');
    if (viewport && follow.current) viewport.scrollTop = viewport.scrollHeight;
  }, [text]);
  return (
    <div
      onScrollCapture={(event) => {
        const viewport = event.target as HTMLElement;
        follow.current = viewport.scrollHeight - viewport.scrollTop <= viewport.clientHeight + 1;
      }}
    >
      <ScrollArea aria-label="Setup output" className="h-52 rounded-card bg-fill">
        <pre
          ref={content}
          className="p-3 font-code text-code wrap-anywhere whitespace-pre-wrap select-text"
        >
          <Revealed text={text} controls />
        </pre>
      </ScrollArea>
    </div>
  );
}
