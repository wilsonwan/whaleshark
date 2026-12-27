import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import type { Direction, Hits, View } from "./desktop";

export function Find({
  input,
  find,
  view,
  close,
}: {
  input: RefObject<HTMLInputElement | null>;
  find: (view: View, text: string, direction: Direction) => Promise<Hits | undefined>;
  view: View;
  close: () => void;
}) {
  const [text, setText] = useState("");
  const [hits, setHits] = useState<Hits>();
  const latest = useRef(0);
  const opened = useRef(view);
  useLayoutEffect(() => {
    input.current?.focus();
    const page = opened.current;
    return () => {
      void find(page, "", "start");
    };
  }, [find, input]);
  async function search(value: string, direction: Direction) {
    const id = ++latest.current;
    if (direction === "start") {
      setText(value);
      setHits(undefined);
    }
    const result = await find(view, value, direction);
    if (id === latest.current && value) setHits(result);
  }
  return (
    <div className="flex items-center gap-1 pt-1">
      <Input
        ref={input}
        aria-label="Find on page"
        placeholder="Find on page"
        value={text}
        maxLength={4096}
        onChange={(event) => void search(event.target.value, "start")}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.key !== "Enter" || event.nativeEvent.isComposing)
            return;
          event.preventDefault();
          if (text) void search(text, event.shiftKey ? "previous" : "next");
        }}
      />
      <span className="shrink-0 px-1 text-small text-muted tabular-nums" aria-live="polite">
        {hits && (hits.total ? `${hits.current} of ${hits.total}` : "No matches")}
      </span>
      <IconButton
        label="Previous match"
        icon={<ChevronUp />}
        disabled={!hits?.total}
        onClick={() => void search(text, "previous")}
      />
      <IconButton
        label="Next match"
        icon={<ChevronDown />}
        disabled={!hits?.total}
        onClick={() => void search(text, "next")}
      />
      <IconButton label="Close find" icon={<X />} onClick={close} />
    </div>
  );
}
