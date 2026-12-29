import { namesOfThreads, threadName } from "@whaleshark/protocol";
import type { Offer, Word } from "./offers";

/** A thread that a message in the chat of a project can name. */
export interface NamedByTitle {
  id: string;
  title: string;
  /** Its last activity, in milliseconds since the epoch. */
  active: number;
  /** The word for how it stands, or empty when that is nothing to tell. */
  standing: string;
  /** Whether the list has it. One that it does not have can still be named by hand. */
  isOffered: boolean;
}

/** The threads that a message can name, as they are now. */
export interface ThreadsToName {
  /** The same list for as long as nothing in it changed. */
  threads: () => readonly NamedByTitle[];
  subscribe: (listener: () => void) => () => void;
}

export type ThreadOffer = Extract<Offer, { kind: "thread" }>;

/** The most characters after "@" for which a title is looked for. */
const maxTitleQuery = 100;
const maxThreadOffers = 50;

/** The word at the caret that opens the list, when it has spaces as titles have. */
export function titleAt(
  text: string,
  caret: number,
  threads: readonly NamedByTitle[],
): Word | null {
  const opened = /(?:^|\s)@([^\s@][^@\r\n]*)$/u.exec(text.slice(0, caret));
  if (!opened) return null;
  const query = opened[1]!;
  if (Array.from(query).length > maxTitleQuery) return null;
  const needle = query.toLowerCase();
  if (!threads.some(({ isOffered, title }) => isOffered && title.toLowerCase().includes(needle)))
    return null;
  for (const name of namesOfThreads(threads).keys())
    if (query.startsWith(name) && /^\s/u.test(query.slice(name.length))) return null;
  return { sign: "@", start: caret - query.length - 1, end: caret, query };
}

/** How well a title fits: 0 when it begins with the words, 1 when a word in it does, 2 within. */
function fit(title: string, needle: string): number {
  const text = title.toLowerCase();
  let at = text.indexOf(needle);
  if (at < 0) return -1;
  if (at === 0) return 0;
  for (; at >= 0; at = text.indexOf(needle, at + 1))
    if (!/[\p{L}\p{N}]$/u.test(text.slice(0, at))) return 1;
  return 2;
}

/** The rows for threads. `ages` holds their order while activity goes on. */
export function threadOffers(
  threads: readonly NamedByTitle[],
  query: string,
  ages: ReadonlyMap<string, number>,
): ThreadOffer[] {
  const needle = query.toLowerCase();
  const age = ({ id, active }: NamedByTitle) => ages.get(id) ?? active;
  return threads
    .flatMap((thread) => {
      const rank = thread.isOffered ? fit(thread.title, needle) : -1;
      return rank < 0 ? [] : [{ thread, rank }];
    })
    .sort((a, b) => a.rank - b.rank || age(b.thread) - age(a.thread))
    .slice(0, maxThreadOffers)
    .map(({ thread }) => {
      const name = threadName(thread, threads);
      return {
        kind: "thread",
        id: thread.id,
        name,
        title: thread.title,
        about: thread.standing,
        active: name === thread.title ? null : thread.active,
      };
    });
}
