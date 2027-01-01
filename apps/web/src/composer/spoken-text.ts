export interface Selection {
  start: number;
  end: number;
}

interface Range extends Selection {
  piece?: number;
  restore: string;
  split?: boolean;
}

export interface Replacement extends Selection {
  value: string;
  words?: string;
}

const joins = /^[\s\p{P}]/u;
const letter = /[\p{L}\p{M}\p{N}]/u;
const space = (before: string, after: string) =>
  before && after && !/\s$/u.test(before) && !joins.test(after) ? " " : "";

const insidePair = (text: string, at: number) => at > 0 && (text.codePointAt(at - 1) ?? 0) > 0xffff;

function moved(position: number, { start, end, value }: Replacement) {
  if (position < start) return position;
  if (position >= end) return position + value.length - (end - start);
  return start + Math.min(position - start, value.length);
}

function difference(before: string, after: string, caret?: number) {
  const delta = after.length - before.length;
  let end = before.length;
  let start = 0;
  const limit = caret === undefined ? end : Math.min(caret, caret - delta);
  while (start < limit && before[start] === after[start]) start++;
  while (end > start && end + delta > start && before[end - 1] === after[end + delta - 1]) end--;
  while (start < end && start < end + delta && before[start] === after[start]) start++;
  return { start, end, value: after.slice(start, end + delta) };
}

/** The parts of one recording still in a live editor. Only intact pieces may be revised. */
export class SpokenText {
  #ranges: Range[] = [];
  #seen = new Set<number>();
  text: string;
  selection: Selection;

  constructor(text: string, selection: Selection) {
    this.text = text;
    this.selection = selection;
  }

  seen(piece: number) {
    return this.#seen.has(piece);
  }

  #replace(change: Replacement, typed: boolean) {
    const { start, end, value } = change;
    const delta = value.length - (end - start);
    const before = this.text;
    this.text = before.slice(0, start) + value + before.slice(end);
    this.selection = {
      start: moved(this.selection.start, change),
      end: moved(this.selection.end, change),
    };
    let left = start;
    let right = end;
    if (typed) {
      if (letter.test(this.text[start] ?? "") || letter.test(before[start] ?? ""))
        while (left > 0 && letter.test(before[left - 1]!)) left--;
      if (
        letter.test(this.text[start + value.length - 1] ?? "") ||
        letter.test(before[end - 1] ?? "")
      )
        while (right < before.length && letter.test(before[right]!)) right++;
    }
    const kept: Range[] = [];
    for (const range of this.#ranges) {
      if (range.end <= left) kept.push(range);
      else if (range.start >= right)
        kept.push({ ...range, start: range.start + delta, end: range.end + delta });
      else {
        if (range.start < left)
          kept.push({ start: range.start, end: left, restore: "", split: true });
        if (range.end > right)
          kept.push({ start: right + delta, end: range.end + delta, restore: "", split: true });
      }
    }
    this.#ranges = kept;
  }

  edit(text: string, selection?: Selection) {
    if (this.text !== text) this.#replace(difference(this.text, text, selection?.end), true);
    if (selection) this.selection = selection;
  }

  prepend(prefix: string, keepBreak: boolean) {
    this.#replace({ start: 0, end: 0, value: prefix + "\n" }, false);
    if (!keepBreak)
      this.#ranges.unshift({ start: prefix.length, end: prefix.length + 1, restore: "" });
  }

  #displaced(start: number, end: number) {
    let restore = this.text.slice(start, end);
    for (const range of this.#ranges.toReversed()) {
      if (range.end <= start || range.start >= end) continue;
      restore =
        restore.slice(0, Math.max(0, range.start - start)) +
        (range.start >= start && range.end <= end ? range.restore : "") +
        restore.slice(range.end - start);
    }
    return restore;
  }

  write(piece: number, text: string, revised: boolean, fits: (next: string) => boolean) {
    const old = revised && this.#ranges.find((range) => range.piece === piece);
    if (revised ? !old : this.seen(piece)) return;
    this.#seen.add(piece);
    const words = text.replace(/\p{Cc}/gu, " ");
    if (!words.trim()) return;
    let { start, end } = old || this.selection;
    if (insidePair(this.text, start)) start++;
    if (insidePair(this.text, end)) end = Math.max(start, end - 1);
    const before = this.text.slice(0, start);
    const after = this.text.slice(end);
    const spoken = space(before, words) + words;
    const suffix = old ? "" : space(spoken, after);
    const change = {
      start,
      end,
      value: spoken + suffix,
      words,
      wordStart: start + spoken.length - words.length,
    };
    if (!fits(before + change.value + after)) return;
    const restore = old ? old.restore : this.#displaced(start, end);
    this.#replace(change, false);
    const caret = start + spoken.length;
    if (!old) this.selection = { start: caret, end: caret };
    this.#ranges.push({ start, end: caret, restore, ...(!old && { piece }) });
    if (suffix) this.#ranges.push({ start: caret, end: caret + suffix.length, restore: "" });
    this.#ranges.sort((a, b) => a.start - b.start);
    return change;
  }

  replaceAll(words: string, fits: (text: string) => boolean) {
    const pieces = this.#ranges.filter((r) => r.piece !== undefined);
    if (
      !pieces.length ||
      pieces.length !== this.#seen.size ||
      pieces.some((r, i) => r.piece !== i || (i > 0 && pieces[i - 1].end !== r.start))
    )
      return;
    const start = pieces[0].start;
    const end = pieces.at(-1)!.end;
    const before = this.text.slice(0, start);
    const prefix = space(before, words);
    const value = prefix + words;
    if (!fits(before + value + this.text.slice(end))) return;
    const restore = this.#displaced(start, end);
    const change = { start, end, value, words, wordStart: start + prefix.length };
    this.#replace(change, false);
    this.#ranges.push({ start, end: start + value.length, restore });
    this.#ranges.sort((a, b) => a.start - b.start);
    return change;
  }

  cancel() {
    const changes: Replacement[] = [];
    while (this.#ranges.length) {
      const range = this.#ranges.pop()!;
      while (this.#ranges.at(-1)?.end === range.start) {
        const previous = this.#ranges.pop()!;
        range.start = previous.start;
        range.restore = previous.restore + range.restore;
        if (previous.split) range.split = true;
      }
      const { start, end } = range;
      const value =
        range.restore ||
        (range.split && /\s/u.test(this.text.slice(start, end))
          ? space(this.text.slice(0, start), this.text.slice(end))
          : "");
      const change = { start, end, value };
      this.#replace(change, false);
      changes.push(change);
    }
    return changes;
  }
}
