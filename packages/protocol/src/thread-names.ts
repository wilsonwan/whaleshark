export interface NameableThread {
  id: string;
  title: string;
}

export interface NamePlace {
  /** The place of "@". */
  start: number;
  /** Where the name ends, exclusive. */
  end: number;
  /** Without the "@". */
  name: string;
}

/** The most threads that one message names. */
export const maxNamedThreads = 20;
/** The longest title, a space and the start of an id in brackets, with some room. */
export const maxThreadNameLength = 210;

const withId = ({ id, title }: NameableThread) => `${title} (${id.slice(0, 4)})`;

/** What stands after "@" for a thread, among all threads of its project. */
export const threadName = (thread: NameableThread, all: readonly NameableThread[]): string =>
  all.some(({ id, title }) => id !== thread.id && title === thread.title)
    ? withId(thread)
    : thread.title;

const opens = /[\s\p{Ps}\p{Pi}\p{Pf}"'＂＇]/u;
const ends = /[\s'’]/u;
const mark = /[\p{P}\p{S}]/u;
const never = /[_/\\]/u;
const wordly = /[\p{L}\p{N}]/u;

const pointAt = (text: string, at: number) => {
  const point = text.codePointAt(at);
  return point === undefined ? undefined : String.fromCodePoint(point);
};

function endsAt(text: string, at: number): boolean {
  const next = pointAt(text, at);
  if (next === undefined || ends.test(next)) return true;
  if (never.test(next) || !mark.test(next)) return false;
  const after = pointAt(text, at + next.length);
  return after === undefined || !wordly.test(after);
}

/**
 * Gives the longest of the names that stands behind the "@" at a place of a text, or undefined. It
 * does not know what is code or a quote.
 */
export function nameReader(
  names: Iterable<string>,
): (text: string, at: number) => string | undefined {
  const byStart = new Map<string, string[]>();
  for (const name of new Set(names)) {
    if (!name) continue;
    const others = byStart.get(name[0]!);
    if (others) others.push(name);
    else byStart.set(name[0]!, [name]);
  }
  for (const some of byStart.values()) some.sort((a, b) => b.length - a.length);
  return (text, at) => {
    if (text[at] !== "@" || (at > 0 && !opens.test(text[at - 1]!))) return undefined;
    return byStart
      .get(text[at + 1] ?? "")
      ?.find((name) => text.startsWith(name, at + 1) && endsAt(text, at + 1 + name.length));
  };
}

type Range = readonly [start: number, end: number];

function codeWithin(text: string, start: number, end: number): Range[] {
  const runs = Array.from(text.slice(start, end).matchAll(/`+/gu), ({ 0: { length }, index }) => ({
    at: start + index,
    length,
  }));
  const last = new Map(runs.map(({ length }, index) => [length, index]));
  const ranges: Range[] = [];
  for (let index = 0; index < runs.length; index++) {
    const { at, length } = runs[index]!;
    if (last.get(length) === index) continue;
    do index++;
    while (runs[index]!.length !== length);
    ranges.push([at, runs[index]!.at + length]);
  }
  return ranges;
}

const quoteLine = /^ {0,3}>/u;
const fenceLine = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/u;
const closingLine = /^[ \t]*(`{3,}|~{3,})\s*$/u;

/** The parts of a text that are code or a quote, in order. */
function silentParts(text: string): Range[] {
  const parts: Range[] = [];
  let fence: { sign: string; at: number } | undefined;
  let plainFrom: number | undefined;
  const endPlain = (at: number) => {
    if (plainFrom !== undefined) parts.push(...codeWithin(text, plainFrom, at));
    plainFrom = undefined;
  };
  for (let at = 0; at <= text.length;) {
    const lineBreak = text.indexOf("\n", at);
    const end = lineBreak < 0 ? text.length : lineBreak;
    const line = text.slice(at, end);
    if (fence) {
      const sign = closingLine.exec(line)?.[1];
      if (sign?.startsWith(fence.sign)) {
        parts.push([fence.at, end]);
        fence = undefined;
      }
    } else {
      const sign = fenceLine.exec(line)?.[1];
      const isQuote = quoteLine.test(line);
      if (sign || isQuote || !line.trim()) endPlain(at);
      else plainFrom ??= at;
      if (sign) fence = { sign, at };
      else if (isQuote) parts.push([at, end]);
    }
    at = end + 1;
  }
  if (fence) parts.push([fence.at, text.length]);
  else endPlain(text.length);
  return parts;
}

/**
 * Where the text has "@" with one of these names. In order, never overlapping, and where several
 * fit the longest. A name in code or in a quote is none.
 */
export function findNames(text: string, names: Iterable<string>): NamePlace[] {
  if (!text.includes("@")) return [];
  const read = nameReader(names);
  const found: NamePlace[] = [];
  let silent: readonly Range[] | undefined;
  let passed = 0;
  for (let at = text.indexOf("@"); at >= 0;) {
    const name = read(text, at);
    if (name !== undefined) {
      silent ??= silentParts(text);
      while (passed < silent.length && silent[passed]![1] <= at) passed++;
      const part = silent[passed];
      if (!part || part[0] > at) {
        const end = at + 1 + name.length;
        found.push({ start: at, end, name });
        at = text.indexOf("@", end);
        continue;
      }
    }
    at = text.indexOf("@", at + 1);
  }
  return found;
}

/** Every name that is understood, with the threads that it fits: more than one is not clear. */
export function namesOfThreads<Thread extends NameableThread>(
  all: readonly Thread[],
): ReadonlyMap<string, readonly Thread[]> {
  const names = new Map<string, Thread[]>();
  const add = (name: string, thread: Thread) => {
    const others = names.get(name);
    if (others) others.push(thread);
    else names.set(name, [thread]);
  };
  for (const thread of all) {
    add(thread.title, thread);
    add(withId(thread), thread);
  }
  return names;
}

/** Where a text names threads of a project, each place with the threads that its name fits. */
export function findThreads<Thread extends NameableThread>(
  text: string,
  all: readonly Thread[],
): (NamePlace & { threads: readonly Thread[] })[] {
  if (!text.includes("@")) return [];
  const names = namesOfThreads(all);
  return findNames(text, names.keys()).map((place) => ({
    ...place,
    threads: names.get(place.name)!,
  }));
}
