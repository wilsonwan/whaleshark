import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useSource } from "../sessions";
import { Button } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { Comment, sendBox, type Asked } from "./comment";
import { DictatedField } from "./DictatedField";
import { finishBeforeSend, micBusy, waitForComment } from "./dictate";
import { focusBox, isComposing } from "./ongoing";
import { stopRecording } from "./recording";
import { useModifiedReturn } from "./return-key";

const gap = 8;
const widest = 320;
const marked = "asked-words";
const ignore = () => {};

/** What the field stands at: words on the page, or their label. */
export type CommentAnchor = Pick<Range, "getBoundingClientRect">;

const within = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

/** Marks the words while the focus is elsewhere, where the browser can. */
function useMark(anchor: CommentAnchor) {
  useLayoutEffect(() => {
    if (!(anchor instanceof Range) || typeof Highlight === "undefined") return;
    const mark = new Highlight(anchor);
    CSS.highlights.set(marked, mark);
    return () => {
      if (CSS.highlights.get(marked) === mark) CSS.highlights.delete(marked);
    };
  }, [anchor]);
}

/** Keeps the field at its anchor, and at the edge of the view where the anchor left it. */
function useAnchored(anchor: CommentAnchor, view: Element | undefined) {
  const field = useRef<HTMLDivElement>(null);
  const last = useRef(new DOMRect());
  const place = useCallback(() => {
    const element = field.current;
    if (!element) return;
    const now = anchor.getBoundingClientRect();
    if (now.width || now.height) last.current = now;
    const at = last.current;
    const window = new DOMRect(0, 0, innerWidth, innerHeight);
    const room = view?.isConnected ? view.getBoundingClientRect() : window;
    element.style.width = `${Math.min(widest, room.width - 2 * gap)}px`;
    const { width, height } = element.getBoundingClientRect();
    const parent = element.offsetParent?.getBoundingClientRect();
    const above = at.top - height - gap;
    const top = above >= room.top + gap ? above : at.bottom + gap;
    const left = at.left + (at.width - width) / 2;
    element.style.top = `${within(top, room.top + gap, room.bottom - height - gap) - (parent?.top ?? 0)}px`;
    element.style.left = `${within(left, room.left + gap, room.right - width - gap) - (parent?.left ?? 0)}px`;
  }, [anchor, view]);
  useLayoutEffect(place);
  useLayoutEffect(() => {
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    for (const element of [field.current, view, view?.firstElementChild])
      if (element) observer?.observe(element);
    document.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      document.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [place, view]);
  return field;
}

/**
  Where a person writes about words that wait in a message box. Each letter goes to the label of
  the words, so that nothing is lost however the field goes away.
*/
export function QuoteComment({
  asked,
  anchor,
  place,
  view,
  close,
}: {
  asked: Asked;
  anchor: CommentAnchor;
  /** Where the anchor is. The field opens in the same dialog. */
  place: Element;
  /** What the field stays in. The window when missing. */
  view?: Element;
  close: () => void;
}) {
  const { box, session } = asked;
  const source = useSource();
  const [comment] = useState(() => new Comment(asked));
  const { words } = comment;
  const field = useAnchored(anchor, view);
  const sendKey = useModifiedReturn();
  useMark(anchor);
  useSyncExternalStore(box.subscribe, box.read);
  const { waits } = comment;

  useLayoutEffect(() => {
    const text = field.current?.querySelector("textarea");
    text?.focus({ preventScroll: true });
    text?.setSelectionRange(text.value.length, text.value.length);
  }, [field]);
  useLayoutEffect(() => {
    waitForComment(box, words);
    return () => {
      stopRecording(words, "finish");
      comment.settle();
    };
  }, [box, comment, words]);
  useEffect(() => {
    if (!waits) close();
  }, [waits, close]);
  useEffect(() => {
    const press = (event: Event) => {
      if (!(event.target instanceof Node && field.current?.contains(event.target))) close();
    };
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, [field, close]);

  const save = (then = ignore) => {
    const agent = source.getState()?.sessions.find((row) => row.id === session)?.agent ?? "";
    finishBeforeSend(words, agent, () => {
      comment.settle();
      if (field.current) {
        focusBox(box);
        close();
      }
      then();
    });
  };
  const send = () => save(() => sendBox(box));
  const cancel = () => {
    stopRecording(words, "cancel");
    comment.cancel();
    focusBox(box);
    close();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || isComposing(words)) return;
    const sends = event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.shiftKey;
    const escapes = event.key === "Escape";
    if (!sends && !escapes) return;
    event.preventDefault();
    event.stopPropagation();
    if (escapes && micBusy(words.read().dictation)) stopRecording(words, "cancel");
    else if (escapes) cancel();
    else if (!event.repeat) send();
  };

  return createPortal(
    <div
      ref={field}
      role="group"
      aria-label="Comment on the words"
      onKeyDownCapture={onKeyDown}
      className="floating-layer no-drag fixed z-40 flex flex-col gap-2 rounded-card p-2 text-ui text-primary"
    >
      <DictatedField
        note
        draft={words}
        session={session}
        label="Comment"
        placeholder="Comment (optional)"
        disabled={false}
        onEnter={save}
        onOpen={ignore}
      />
      <div className="flex justify-end gap-1">
        <Button size="small" variant="quiet" onClick={cancel}>
          Cancel
        </Button>
        <Button size="small" onClick={() => save()}>
          Save{" "}
          <KeyHint className="bg-transparent">
            <span aria-hidden>↵</span>
          </KeyHint>
        </Button>
        <Button size="small" variant="primary" title={sendKey} onClick={send}>
          Send
        </Button>
      </div>
    </div>,
    place.closest('[role="dialog"]') ?? document.body,
  );
}
