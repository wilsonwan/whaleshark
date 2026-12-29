import { useLayoutEffect, useRef, useState } from "react";

export interface Highlight {
  query: string;
  key: string | null;
}

interface Nudge {
  from: string | null;
  sent: boolean;
}

/**
  Base UI keeps the highlight at its index instead, and offers no way to set it: moving the
  pointer over an item is the one way it takes, so the item is given that event. Each move Base UI
  makes on its own is answered once: if it does not take the item back, its own choice is kept.
  Each new `start` highlights its item when its query comes, or without a key the first one.
*/
export function useKeptHighlight(
  list: React.RefObject<HTMLDivElement | null>,
  query: string,
  start?: Highlight,
) {
  const wanted = useRef<Highlight>({ query, key: null });
  const started = useRef<Highlight>(undefined);
  const nudge = useRef<Nudge | null>(null);
  const [, look] = useState<object>();
  useLayoutEffect(() => {
    const items = [...(list.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [])];
    if (start && started.current !== start && start.query === query && items.length) {
      started.current = start;
      wanted.current = { query, key: start.key ?? items[0]!.dataset.key! };
      nudge.current = null;
    }
    const item = items.find((element) => element.dataset.key === wanted.current.key);
    if (wanted.current.query !== query || !item) {
      const shown = items.find((element) => element.hasAttribute("data-highlighted"));
      wanted.current = { query, key: shown?.dataset.key ?? null };
      nudge.current = null;
    } else if (!item.hasAttribute("data-highlighted")) {
      if (nudge.current) nudge.current.sent = true;
      item.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, movementX: 1 }));
    }
  });
  return (key: string | null, reason: string) => {
    const movedOnItsOwn =
      reason === "none" && wanted.current.query === query && wanted.current.key !== key;
    if (movedOnItsOwn && nudge.current?.from !== key) {
      nudge.current = { from: key, sent: false };
      look({});
      return;
    }
    if (movedOnItsOwn && !nudge.current?.sent) return;
    nudge.current = null;
    wanted.current = { query, key };
  };
}
