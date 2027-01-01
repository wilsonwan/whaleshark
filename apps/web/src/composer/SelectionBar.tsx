import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Excerpt } from "./excerpts";
import { useAsk, type Ask } from "./ask";
import type { Asked } from "./comment";
import { QuoteComment, type CommentAnchor } from "./QuoteComment";
import { askInSideChat } from "./side-chat";
import { useSource, type Session } from "../sessions";
import { canHaveSideChat } from "../side-chat";
import { useToolsPaneBeside } from "../shell";
import { useCapabilities } from "../new-session";
import { WordsBar } from "../ui/WordsBar";
import { selectedWords, type SelectedWords } from "./selection";

export function useWordActions(session: Session) {
  const source = useSource();
  const ask = useAsk(session);
  const capabilities = useCapabilities(source, session.agent);
  const hasToolsPane = useToolsPaneBeside();
  const hasPage = hasToolsPane || session.mission?.part !== undefined;
  return {
    ask,
    askAside:
      ask && hasPage && canHaveSideChat(session, capabilities)
        ? (excerpt: Excerpt) => askInSideChat(source, session, excerpt)
        : undefined,
  };
}

export function SelectionArea({
  session,
  close,
  children,
}: {
  session: Session;
  close?: () => void;
  children: ReactNode;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const actions = useWordActions(session);
  return (
    <div ref={setRoot} className="contents">
      {children}
      <SelectionBar
        root={root}
        {...actions}
        floating
        leaves={!!close}
        beforeAsk={(ask) => {
          close?.();
          ask();
        }}
      />
    </div>
  );
}

const gap = 8;

const between = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** What can be done with the words selected in `root`. It stands in the parent of `root`. */
export function SelectionBar({
  root,
  ask,
  askAside,
  readFrom,
  floating = false,
  page,
  dismiss,
  beforeAsk,
  leaves = false,
  onComment,
}: {
  root: HTMLElement | null;
  readFrom?: (range: Range) => (() => void) | undefined;
  floating?: boolean;
  page?: SelectedWords;
  dismiss?: () => void;
  beforeAsk?: (run: () => void) => void;
  /** Whether asking closes the place of the words, so that no comment can be written there. */
  leaves?: boolean;
  /** Told when a comment on the words begins, and when it ends. */
  onComment?: (open: boolean) => void;
  ask: Ask | null;
  /** Asks in the side chat of the session. */
  askAside?: ((excerpt: Excerpt) => void) | undefined;
}) {
  const [local, setSelected] = useState<SelectedWords | null>(null);
  const selected = page ?? local;
  const [asked, setAsked] = useState<(Asked & { anchor: CommentAnchor }) | null>(null);
  const endComment = useCallback(() => {
    setAsked(null);
    onComment?.(false);
  }, [onComment]);
  useEffect(() => {
    if (asked && selected) endComment();
  }, [asked, selected, endComment]);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!root) return;
    if (page) {
      const outside = (event: Event) => {
        if (!bar.current?.contains(event.target as Node)) dismiss?.();
      };
      document.addEventListener("pointerdown", outside, true);
      return () => document.removeEventListener("pointerdown", outside, true);
    }
    let pressed = false;
    const read = () => {
      if (pressed) return;
      setSelected(selectedWords(root));
    };
    const down = (event: PointerEvent) => {
      pressed = event.pointerType !== "touch" && event.button === 0;
    };
    const up = () => {
      pressed = false;
      read();
    };
    document.addEventListener("selectionchange", read);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    return () => {
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
    };
  }, [root, page, dismiss]);

  const place = useCallback(() => {
    const element = bar.current;
    if (!element || !root || !selected) return;
    const words = selected.range.getBoundingClientRect();
    const view = floating
      ? new DOMRect(0, 0, innerWidth, innerHeight)
      : root.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    const above = words.top - height - gap;
    const below = words.bottom + gap;
    const top = above >= view.top + gap ? above : below;
    const lowest = view.bottom - height - gap;
    const left = words.left + (words.width - width) / 2;
    element.style.visibility =
      words.bottom < view.top || words.top > view.bottom ? "hidden" : "visible";
    if (floating) {
      const parent = element.offsetParent?.getBoundingClientRect();
      element.style.zIndex = "60";
      element.style.top = `${between(top, gap, lowest) - (parent?.top ?? 0)}px`;
      element.style.left = `${between(left, gap, view.right - width - gap) - (parent?.left ?? 0)}px`;
      return;
    }
    element.style.top = `${between(top, view.top + gap, lowest) - view.top + root.offsetTop}px`;
    element.style.left = `${between(left, view.left + gap, view.right - width - gap) - view.left + root.offsetLeft}px`;
  }, [root, selected, floating]);
  useLayoutEffect(place, [place]);
  useEffect(() => {
    if (!root || !selected) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(root);
    const scrollRoot = floating ? document : root;
    scrollRoot.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      scrollRoot.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [root, selected, place, floating]);

  if (asked && !selected && root)
    return (
      <QuoteComment
        asked={asked}
        anchor={asked.anchor}
        place={root}
        view={floating ? undefined : root}
        close={endComment}
      />
    );
  if (!selected || !root) return null;
  const { excerpt, range } = selected;
  async function copy() {
    await navigator.clipboard.writeText(excerpt.text);
    document.getSelection()?.removeAllRanges();
    setSelected(null);
    dismiss?.();
  }
  const then = (act: Ask | null | undefined) =>
    act &&
    (() => {
      const comment = (words: Asked) => {
        setAsked({ ...words, anchor: range });
        onComment?.(true);
      };
      document.getSelection()?.removeAllRanges();
      setSelected(null);
      dismiss?.();
      const run = () => act(excerpt, leaves ? undefined : comment);
      if (beforeAsk) beforeAsk(run);
      else run();
    });
  const read = readFrom && range instanceof Range ? readFrom(range) : undefined;
  const toolbar = (
    <WordsBar
      key={excerpt.text}
      ref={bar}
      copy={copy}
      read={
        read &&
        (() => {
          document.getSelection()?.removeAllRanges();
          setSelected(null);
          read();
        })
      }
      ask={then(ask)}
      askAside={then(askAside)}
    />
  );
  return floating
    ? createPortal(toolbar, root.closest('[role="dialog"]') ?? document.body)
    : toolbar;
}
