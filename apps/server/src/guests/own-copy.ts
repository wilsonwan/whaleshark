import {
  maxNoticeTitleLength,
  maxSessionLineLength,
  type GuestLinkLasts,
  type Notification,
  type Result,
  type TimelineItem,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import { visibleLine } from "../hub/notice.ts";
import type { Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { cleaned, GuestCopy, type CopyChange } from "./copy.ts";
import type { Hider } from "./hide.ts";
import type { Surroundings } from "./places.ts";
import { maxCopyItems } from "./program/wire.ts";

/** A live answer reaches guests this often, and a long one less often. */
const quickMs = 200;
const slowMs = 1000;
const longText = 8 * 1024;
export const maxTitleLength = 200;
const spans = { hour: "an hour", day: "a day", week: "a week" } as const;

export type GuestNotice = Pick<Notification, "guest" | "cause" | "title" | "text" | "by">;

/** What a person is told of a link. `guest` is the id of the link, or of the loan that it uses. */
export function linkNotice(
  guest: string,
  { name, lasts }: { name: string; lasts: GuestLinkLasts },
  title: string,
): GuestNotice {
  const about = title ? `“${title}”` : "a session without a title";
  return {
    guest,
    cause: "guest-link",
    title: visibleLine(`A guest link was made for ${name}`, maxNoticeTitleLength),
    text: visibleLine(`For ${spans[lasts]}, for ${about}`, maxSessionLineLength),
  };
}

export interface CopyOptions {
  directory: Pick<Directory, "get">;
  sessions: Pick<Sessions, "subscribe" | "fetch">;
  /** The folders of a session, and the person's own one. */
  around: (session: string) => Surroundings;
  hider: Pick<Hider, "hide">;
  clock: SessionClock;
}

/** What a guest may see of a session of this computer, kept up to date until it ends. */
export interface OwnCopy {
  readonly copy: Pick<GuestCopy, "name" | "all">;
  readonly title: string;
  /** Takes a later title of the session, and gives whether guests see another one now. */
  rename: (title: string) => boolean;
  end: () => void;
}

/** Whether there is such a session that is not archived. */
export function isOpen(directory: Pick<Directory, "get">, session: string): boolean {
  const data = directory.get("session", session)?.data;
  return data !== undefined && data.archivedAt == null;
}

/** The number of the newest item of a session. */
export function newestOf(sessions: Pick<Sessions, "subscribe">, session: string): number {
  const { result, unsubscribe } = sessions.subscribe({ session }, () => {});
  unsubscribe();
  return result.seq;
}

/** Undefined when there is no such session. Nothing up to the item `after` is copied. */
export function copyOf(
  { directory, sessions, around, hider, clock }: CopyOptions,
  { session, after }: { session: string; after: number },
  changed: (change: CopyChange) => void,
  replaced: () => void,
): OwnCopy | undefined {
  if (!isOpen(directory, session)) return undefined;
  const clean = (title: string) =>
    visibleLine(cleaned(title, { grows: false }, around(session), hider), maxTitleLength) ?? "";
  function load(page: Result<"timeline.fetch">) {
    const copy = new GuestCopy({ around: () => around(session), hider, after });
    const items = [...page.items];
    while (page.older && items.length < maxCopyItems) {
      const before = items.reduce((least, { seq }) => Math.min(least, seq), Infinity);
      if (before <= after) break;
      page = sessions.fetch({ session, before });
      if (!page.items.length) break;
      items.push(...page.items);
    }
    copy.take(items);
    return copy;
  }
  const waiting = new Map<string, TimelineItem>();
  let timer: unknown;
  const pass = () => {
    timer = undefined;
    const change = copy.take([...waiting.values()]);
    waiting.clear();
    if (change.items.length) changed(change);
  };
  const { result, unsubscribe } = sessions.subscribe(
    { session },
    ({ previous, seq: next, items }) => {
      const gap = previous !== seq;
      seq = next;
      if (gap) {
        clock.clearTimeout(timer);
        timer = undefined;
        waiting.clear();
        copy = load(sessions.fetch({ session }));
        replaced();
        return;
      }
      for (const item of items) if (item.seq > after) waiting.set(item.id, item);
      if (!waiting.size || timer !== undefined) return;
      const isLong = items.some((item) => item.kind === "agent" && item.text.length > longText);
      timer = clock.setTimeout(pass, isLong ? slowMs : quickMs);
    },
  );
  let seq = result.seq;
  let copy = load(result);
  let title = clean(directory.get("session", session)?.data.title ?? "");
  return {
    get copy() {
      return copy;
    },
    get title() {
      return title;
    },
    rename(given) {
      const before = title;
      title = clean(given);
      return title !== before;
    },
    end() {
      unsubscribe();
      clock.clearTimeout(timer);
    },
  };
}
