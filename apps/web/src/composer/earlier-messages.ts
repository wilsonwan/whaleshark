import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { newKey, useSource } from "../sessions";
import type { TimelineHandle, WrittenMessages } from "../timeline";
import { micBusy } from "./dictate";
import { sentAgain, type Chip, type Draft } from "./drafts";

export const earlierFailedText = "Earlier messages could not be loaded.";
export const broughtBackText = "An earlier message is in the box.";
export const emptyAgainText = "The box is empty again.";

/** The most pages that are read for one press of the key. */
export const mostPages = 10;

type OwnMessage = WrittenMessages["messages"][number];

interface BroughtBack {
  seq: number;
  text: string;
  chips: readonly Chip[];
}

/** What was read of the conversation below `upTo`, without a missing part. */
type ReadPages = WrittenMessages & { upTo: number };

const nothingWritten: WrittenMessages = { messages: [], from: Infinity, hasOlder: true };

/** Puts messages that the person sent before into the empty box, with the up and down keys. */
export function useEarlierMessages({
  session,
  draft,
  field,
  timeline,
  blocked,
}: {
  session: string;
  draft: Draft;
  field: RefObject<HTMLTextAreaElement | null>;
  /** The keys only move the caret without it. */
  timeline: RefObject<TimelineHandle | null> | undefined;
  blocked: boolean;
}) {
  const source = useSource();
  const back = useRef<BroughtBack | null>(null);
  const pagesRead = useRef<ReadPages | null>(null);
  const search = useRef<{ revision: object; pages: number } | null>(null);
  const caretToEnd = useRef(false);
  const [said, setSaid] = useState<{ key: number; text: string } | null>(null);

  useEffect(() => {
    const stop = draft.subscribe(() => {
      const { text, chips } = draft.read();
      const { current } = back;
      if (
        current?.text === text &&
        current.chips.length === chips.length &&
        current.chips.every((chip, index) => chip === chips[index])
      )
        return;
      back.current = null;
      caretToEnd.current = false;
    });
    return () => {
      stop();
      back.current = null;
      search.current = null;
    };
  }, [draft]);

  useLayoutEffect(() => {
    const element = field.current;
    if (!caretToEnd.current || !element || element.value !== draft.read().text) return;
    caretToEnd.current = false;
    element.setSelectionRange(element.value.length, element.value.length);
    element.scrollTop = element.scrollHeight;
  });

  const place = () => back.current?.seq ?? Infinity;

  const known = (): WrittenMessages => {
    const shown = timeline?.current?.written() ?? nothingWritten;
    const { current: read } = pagesRead;
    if (!read || read.from >= shown.from || read.upTo < Math.min(shown.from, place())) return shown;
    return {
      messages: [...shown.messages, ...read.messages.filter(({ seq }) => seq < shown.from)],
      from: read.from,
      hasOlder: read.hasOlder,
    };
  };

  const isSendable = ({ text, attachments }: OwnMessage) => !!text || !!attachments?.length;
  const older = () => known().messages.find((row) => row.seq < place() && isSendable(row));
  const newer = () => known().messages.findLast((row) => row.seq > place() && isSendable(row));

  const show = (message?: OwnMessage) => {
    // A text field gives every line break back as "\n".
    const text = message?.text.replace(/\r\n?/gu, "\n") ?? "";
    const chips = sentAgain(newKey(), message?.attachments);
    back.current = message ? { seq: message.seq, text, chips } : null;
    draft.update({ text, chips, spans: [], failure: null });
    caretToEnd.current = true;
    setSaid((last) => ({
      key: (last?.key ?? 0) + 1,
      text: message ? broughtBackText : emptyAgainText,
    }));
  };

  /** Whether the keys take what stands in the box away and lose nothing by it. */
  const isFree = (element: HTMLTextAreaElement) => {
    const { text, chips, excerpts, replaces, taking, dictation } = draft.read();
    if (blocked || excerpts.length || replaces || taking || micBusy(dictation)) return false;
    if (!back.current) return !text && !chips.length;
    return (
      element.selectionStart === element.value.length &&
      element.selectionEnd === element.value.length
    );
  };

  const readEarlier = async (mine: NonNullable<typeof search.current>) => {
    const isWanted = () =>
      search.current === mine &&
      mine.revision === draft.revision &&
      !!field.current &&
      document.activeElement === field.current &&
      isFree(field.current);
    while (mine.pages < mostPages && known().hasOlder) {
      mine.pages++;
      const before = Math.min(known().from, place());
      const page = await source
        .fetchTimeline(session, before === Infinity ? undefined : before)
        .catch(() => null);
      if (!isWanted()) return;
      const { current: conversation } = timeline ?? {};
      if (!conversation) return;
      if (!page) return draft.update({ note: earlierFailedText });
      const { current: read } = pagesRead;
      const above = read?.from === before ? read : null;
      const first = page.items[0]?.seq;
      pagesRead.current = {
        upTo: above?.upTo ?? before,
        messages: [...(above?.messages ?? []), ...conversation.ownMessages(page.items)],
        from: page.hasOlder ? (first ?? before) : 0,
        hasOlder: page.hasOlder && first !== undefined,
      };
      const found = older();
      if (found) return show(found);
    }
  };

  const seek = () => {
    if (draft.read().note === earlierFailedText) draft.update({ note: undefined });
    const { revision } = draft;
    if (search.current) {
      if (search.current.revision !== revision) {
        search.current.revision = revision;
        search.current.pages = 0;
      }
      return;
    }
    const mine = { revision, pages: 0 };
    search.current = mine;
    void readEarlier(mine).finally(() => {
      if (search.current === mine) search.current = null;
    });
  };

  /** Returns whether it used the key. */
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const isUp = event.key === "ArrowUp";
    if (
      !timeline ||
      !(isUp || event.key === "ArrowDown") ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !isFree(event.currentTarget) ||
      (!back.current && (!isUp || event.repeat))
    )
      return false;
    event.preventDefault();
    if (event.repeat) return true;
    if (!isUp) show(newer());
    else {
      const message = older();
      if (message) show(message);
      else if (known().hasOlder) seek();
    }
    return true;
  };

  return { keyDown, said };
}
