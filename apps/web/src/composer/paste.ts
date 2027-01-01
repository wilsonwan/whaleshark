import {
  useLayoutEffect,
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { newKey, ready, useConnection, useSource, type AgentCapabilities } from "../sessions";
import { tooLong } from "./length";
import { addFiles } from "./attachments";
import { needsLockSpace } from "./message-secrets";
import type { Chip, Draft } from "./drafts";

export interface PastedText {
  id: string;
  text: string;
  lines: number;
  start: number;
  end: number;
  into: string;
  retryOnly?: boolean;
}

interface SelectionEdit {
  before: string;
  start: number;
  end: number;
}

function replacesSelection(edit: SelectionEdit, value: string) {
  const { before } = edit;
  return (
    edit.end + value.length - before.length >= edit.start &&
    value.startsWith(before.slice(0, edit.start)) &&
    value.endsWith(before.slice(edit.end))
  );
}

function followEdit(paste: PastedText, value: string, edit: SelectionEdit | undefined) {
  const before = paste.into;
  if (before === value) return;
  if (edit?.before === before && replacesSelection(edit, value))
    return followReplacement(paste, value, edit.start, edit.end);
  let first = 0;
  while (first < before.length && before[first] === value[first]) first++;
  const delta = value.length - before.length;
  let last = before.length;
  while (last > first && last + delta > first && before[last - 1] === value[last + delta - 1])
    last--;
  followReplacement(paste, value, first, last);
}

export function followReplacement(paste: PastedText, value: string, first: number, last: number) {
  const delta = value.length - paste.into.length;
  paste.into = value;
  if (first >= paste.end) return;
  if (last <= paste.start) {
    paste.start += delta;
    paste.end += delta;
  } else {
    paste.start = paste.end = Math.min(first, paste.start);
  }
}

export function usePaste(
  field: RefObject<HTMLTextAreaElement | null>,
  draft: Draft,
  capabilities: AgentCapabilities,
  value: string,
  change: (next: string, chips?: readonly Chip[], start?: number, command?: string) => void,
  disabled: boolean,
) {
  const source = useSource();
  const connected = ready(useConnection());
  const inline = useRef(false);
  const caret = useRef<number | undefined>(undefined);
  const selection = useRef<SelectionEdit | undefined>(undefined);
  const chips = draft.read().chips;
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    function remember(this: HTMLTextAreaElement) {
      const { selectionStart: start, selectionEnd: end } = this;
      selection.current =
        start === end && !this.value.includes("🔒")
          ? undefined
          : { before: this.value, start, end };
    }
    element.addEventListener("beforeinput", remember);
    return () => element.removeEventListener("beforeinput", remember);
  }, [field]);

  function putIn(chip: Chip, original = false) {
    const paste = chip.paste;
    const element = field.current;
    if (!paste || disabled || !element || !draft.read().chips.includes(chip)) return;
    const start = original ? paste.start : element.selectionStart;
    const end = original ? paste.end : element.selectionEnd;
    const text = paste.text.replace(/\r\n?/gu, "\n");
    const next = value.slice(0, start) + text + value.slice(end);
    if (tooLong(next, draft.read().excerpts)) {
      if (original) paste.retryOnly = true;
      draft.update({ failure: "The pasted text is too long to fit in this message." });
      return;
    }
    caret.current = start + text.length;
    if (chip.state === "uploading") chip.controller.abort();
    change(
      next,
      draft.read().chips.filter((other) => other !== chip),
      start,
    );
    element.focus();
  }

  useLayoutEffect(() => {
    const at = caret.current;
    if (at !== undefined) {
      caret.current = undefined;
      field.current?.setSelectionRange(at, at);
    }
    const edit = selection.current;
    selection.current = undefined;
    for (const chip of chips) {
      if (chip.paste && (chip.state === "uploading" || chip.state === "failed"))
        followEdit(chip.paste, value, edit);
    }
    const failed = chips.find(
      (chip) => chip.paste && !chip.paste.retryOnly && chip.state === "failed",
    );
    if (failed) putIn(failed, true);
  });

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    inline.current =
      (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v";
  }

  function paste(
    event: ClipboardEvent<HTMLTextAreaElement>,
    review?: (start: number, end: number, text: string) => boolean,
  ) {
    const plain = inline.current;
    inline.current = false;
    if (plain) return false;
    if (
      !disabled &&
      !event.clipboardData.files.length &&
      review?.(
        event.currentTarget.selectionStart,
        event.currentTarget.selectionEnd,
        event.clipboardData.getData("text/plain"),
      )
    ) {
      event.preventDefault();
      return true;
    }
    if (disabled || !connected || !capabilities.files || event.clipboardData.files.length)
      return false;
    const text = event.clipboardData.getData("text/plain");
    if (text.length < 80) return false;
    let lines = 1;
    let characters = 0;
    let previous = "";
    for (const character of text) {
      characters++;
      if (character === "\r" || (character === "\n" && previous !== "\r")) lines++;
      previous = character;
    }
    if (lines <= 80 && characters <= 5000) return false;
    const file = new File([text], "Pasted text.txt", { type: "text/plain" });
    const { selectionStart: start, selectionEnd: end } = event.currentTarget;
    if (
      !addFiles(source, draft, [file], capabilities, {
        id: newKey(),
        text,
        lines,
        start,
        end,
        into: value,
      })
    ) {
      event.preventDefault();
    }
    return true;
  }
  return {
    input: (next: string, command?: string) => {
      const edit = selection.current;
      if (edit?.before === value && needsLockSpace(value, edit.start, next.charAt(edit.start))) {
        const end = edit.end + next.length - value.length;
        if (end > edit.start && replacesSelection(edit, next)) {
          caret.current = end + 1;
          next = next.slice(0, edit.start) + " " + next.slice(edit.start);
        }
      }
      change(next, undefined, edit?.start, command);
    },
    keyDown,
    keyUp: () => {
      inline.current = false;
    },
    paste,
    putIn,
    retry: (chip: Chip) => {
      if (!connected || disabled || !chip.paste || !draft.read().chips.includes(chip)) return;
      chip.paste.retryOnly = true;
      const file = new File([chip.paste.text], "Pasted text.txt", { type: "text/plain" });
      const error = addFiles(source, draft, [file], capabilities, chip.paste);
      if (error) draft.update({ failure: error });
    },
  };
}
