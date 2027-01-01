import { readyFiles, type Draft, type Insertion } from "./drafts";
import { pickedCommand, withNotes } from "./excerpts";
import { tooLong } from "./length";
import { boxField, keepCaret } from "./ongoing";
import { followReplacement } from "./paste";
import { moveSpans, spanLimit, type Span } from "./spans";
import { SpokenText, type Replacement } from "./spoken-text";

function selection(field: HTMLTextAreaElement) {
  return { start: field.selectionStart, end: field.selectionEnd };
}

export function spokenDraft(draft: Draft, initial: HTMLTextAreaElement) {
  const speech = new SpokenText(draft.read().text, selection(initial));
  const field = () => boxField(draft) ?? initial;
  let undo: Insertion | undefined;
  let moved = false;
  let failure: string | null = null;

  function follow(editor = boxField(draft)) {
    const { text } = draft.read();
    const range = editor?.value === text ? selection(editor) : undefined;
    if (text !== speech.text) {
      undo = undefined;
      moved = false;
    } else if (
      undo &&
      range &&
      (range.start !== speech.selection.start || range.end !== speech.selection.end)
    )
      moved = true;
    speech.edit(text, range);
  }

  const unsubscribe = draft.subscribe(() => {
    if (draft.read().text !== speech.text) follow();
  });
  const forgetCaret = keepCaret(draft, {
    read: follow,
    restore(editor) {
      if (editor.value === speech.text)
        editor.setSelectionRange(speech.selection.start, speech.selection.end);
    },
  });

  function stop() {
    unsubscribe();
    forgetCaret();
  }

  function snapshot(): Insertion {
    const editor = field();
    return {
      original: speech.text,
      originalCommand: draft.read().command,
      originalSpans: draft.read().spans,
      ...speech.selection,
      caret: speech.selection.start,
      scroll: editor.scrollTop,
    };
  }

  function prepend(text: string, spans: readonly Span[]) {
    follow();
    undo ??= snapshot();
    speech.prepend(text, !!undo.original);
    const prefix = undo.original ? text + "\n" : text;
    undo = {
      ...undo,
      original: prefix + undo.original,
      originalCommand: pickedCommand(prefix + undo.original, undo.originalCommand),
      originalSpans: [...spans, ...moveSpans(undo.originalSpans, 0, 0, prefix.length, false)].slice(
        -spanLimit,
      ),
      start: undo.start + prefix.length,
      end: undo.end + prefix.length,
      caret: speech.selection.start,
      selectionEnd: speech.selection.end,
    };
    return undo;
  }

  function apply(changes: (Replacement & { wordStart?: number })[], cancelled = false) {
    const current = draft.read();
    let { text, spans } = current;
    for (const { start, end, value, words, wordStart } of changes) {
      const next = text.slice(0, start) + value + text.slice(end);
      for (const { paste, state } of current.chips) {
        if (paste?.into === text && (state === "uploading" || state === "failed"))
          followReplacement(paste, next, start, end);
      }
      spans = moveSpans(spans, start, end, value.length, false);
      if (words && wordStart !== undefined)
        spans = [
          ...spans,
          { start: wordStart, end: wordStart + words.length, original: words },
        ].slice(-spanLimit);
      text = next;
    }
    const editor = field();
    const original = cancelled && undo?.original === text ? undo : undefined;
    const restored = moved ? undefined : original;
    const insertion = {
      ...(cancelled ? snapshot() : undo!),
      caret: restored?.start ?? speech.selection.start,
      selectionEnd: restored?.end ?? speech.selection.end,
      direction: editor.selectionDirection,
      scroll: editor.scrollTop,
    };
    return {
      text,
      spans: original?.originalSpans ?? spans,
      ...(original?.originalCommand && { command: original.originalCommand }),
      insertion,
    };
  }

  function problem(text: string) {
    const { excerpts, command, chips } = draft.read();
    return tooLong(text, withNotes(excerpts, readyFiles(chips)), command, draft.textLimit);
  }

  function fits(text: string) {
    failure ??= problem(text);
    return !failure;
  }

  function write(piece: number, text: string, revised: boolean) {
    follow();
    undo ??= snapshot();
    const change = speech.write(piece, text, revised, fits);
    if (!change) return false;
    draft.update(apply([change]), change.start);
    return true;
  }

  function replaceAll(text: string) {
    follow();
    undo ??= snapshot();
    const change = speech.replaceAll(text, (next) => !problem(next));
    if (!change) return;
    draft.update(apply([change]), change.start);
  }

  function append(pieces: Iterable<string>) {
    follow();
    speech.selection = { start: speech.text.length, end: speech.text.length };
    undo = snapshot();
    const changes = [];
    let piece = 0;
    for (const text of pieces) {
      const change = speech.write(piece++, text, false, fits);
      if (failure) return;
      if (change) changes.push(change);
    }
    if (changes.length) return apply(changes);
  }

  function cancel() {
    follow();
    const changes = speech.cancel();
    if (changes.length) draft.update(apply(changes, true));
  }

  return {
    write,
    replaceAll,
    prepend,
    append,
    cancel,
    stop,
    seen: (piece: number) => speech.seen(piece),
    failure: () => failure ?? problem(draft.read().text),
  };
}
