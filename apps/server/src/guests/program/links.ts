import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { CopyItem, LinkOrder } from "./wire.ts";
import { maxStreams, maxSuggestionsAnHour } from "./wire.ts";

export const firstItems = 200;
const firstCharacters = 256 * 1024;
const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
export const maxWrongTries = 120;
export const maxWrongTriesOfOne = 30;
const maxAddresses = 1000;

export type Line =
  | {
      kind: "start";
      copy: string;
      rev: number;
      title: string;
      until: number;
      suggest: boolean;
      /** Whether `items` replace what the page holds. */
      fresh: boolean;
      older: boolean;
      away: boolean;
      items: CopyItem[];
    }
  | { kind: "items"; rev: number; items: CopyItem[] }
  | { kind: "title"; title: string }
  | { kind: "away"; away: boolean }
  | { kind: "ended" };

export interface Stream {
  send(line: Line): void;
  end(): void;
}

const hash = (text: string) => createHash("sha256").update(text).digest();

/** What a link that does not exist is compared with, so that it costs the same work. */
const nothing = { secret: randomBytes(32), cookie: randomBytes(32) };

/** The last of the items, as many as one answer holds. */
function lastOf(items: readonly CopyItem[]): CopyItem[] {
  let characters = 0;
  let start = items.length;
  while (start > 0 && items.length - start < firstItems) {
    characters += (items[start - 1] as CopyItem).text.length;
    if (characters > firstCharacters && start < items.length) break;
    start--;
  }
  return items.slice(start);
}

export class Link {
  readonly id: string;
  readonly secret: Buffer;
  copy: string;
  readonly until: number;
  readonly suggest: boolean;
  cookie: Buffer | null;
  title: string;
  away: boolean;
  items: CopyItem[] = [];
  rev = 0;
  /** The first item the server still holds. */
  first = 0;
  readonly streams = new Set<Stream>();
  /** Set while the items of another copy come in, of which the pages hear once they are whole. */
  #isFilling = false;
  /** Set while the server is asked whether this browser is the first to open the link. */
  opening: ((ok: boolean) => void) | undefined;
  /** Set while the server is asked to take a suggestion. */
  suggesting: ((answer: "taken" | "waiting" | "limit") => void) | undefined;
  suggested: number[] = [];

  constructor(order: LinkOrder) {
    this.id = order.id;
    this.secret = Buffer.from(order.secret, "base64");
    this.cookie = order.cookie === null ? null : Buffer.from(order.cookie, "base64");
    this.until = order.until;
    this.title = order.title;
    this.suggest = order.suggest;
    this.copy = order.copy;
    this.away = order.away;
  }

  /** Lets go of every item, and keeps the pages as they are until `restart`. */
  startOver(copy: string): void {
    this.copy = copy;
    this.items = [];
    this.rev = 0;
    this.first = 0;
    this.#isFilling = true;
  }

  restart(): void {
    this.#isFilling = false;
    this.tell(this.start(undefined, 0));
  }

  put(items: readonly CopyItem[], first: number): void {
    this.first = first;
    for (const item of items) {
      this.rev = Math.max(this.rev, item.rev);
      const at = this.items.findLastIndex(({ n }) => n <= item.n);
      if (this.items[at]?.n === item.n) this.items[at] = item;
      else this.items.splice(at + 1, 0, item);
    }
    const gone = this.items.findIndex(({ n }) => n >= first);
    if (gone !== 0) this.items.splice(0, gone === -1 ? this.items.length : gone);
    if (items.length && !this.#isFilling)
      this.tell({ kind: "items", rev: this.rev, items: [...items] });
  }

  tell(line: Line): void {
    for (const stream of this.streams) stream.send(line);
  }

  start(copy: string | undefined, rev: number): Line {
    const { title, until, suggest, away, rev: now } = this;
    const base = { kind: "start" as const, copy: this.copy, rev: now, title, until, suggest, away };
    if (copy === this.copy && rev <= this.rev) {
      const items = this.items.filter((item) => item.rev > rev);
      if (lastOf(items).length === items.length)
        return { ...base, fresh: false, older: false, items };
    }
    const items = lastOf(this.items);
    return { ...base, fresh: true, older: this.items.length > items.length, items };
  }

  older(before: number): { items: CopyItem[]; older: boolean } {
    const end = this.items.findIndex(({ n }) => n >= before);
    const held = end === -1 ? this.items : this.items.slice(0, end);
    const items = lastOf(held);
    return { items, older: held.length > items.length };
  }

  join(stream: Stream): boolean {
    if (this.streams.size >= maxStreams) return false;
    this.streams.add(stream);
    return true;
  }

  maySuggest(now: number): boolean {
    this.suggested = this.suggested.filter((at) => at > now - hourMs);
    if (this.suggested.length >= maxSuggestionsAnHour) return false;
    this.suggested.push(now);
    return true;
  }

  end(): void {
    this.tell({ kind: "ended" });
    for (const stream of this.streams) stream.end();
    this.streams.clear();
    this.opening?.(false);
    this.suggesting?.("limit");
    this.items = [];
  }
}

/** The links that work, by their public ids. */
export class Links {
  readonly #links = new Map<string, Link>();

  get(id: string): Link | undefined {
    return this.#links.get(id);
  }

  set(order: LinkOrder): Link {
    this.#links.get(order.id)?.end();
    const link = new Link(order);
    this.#links.set(order.id, link);
    return link;
  }

  stop(id: string): void {
    this.#links.get(id)?.end();
    this.#links.delete(id);
  }

  /** The link that this secret or this cookie is right for. A wrong one costs the same work. */
  find(
    id: string,
    kind: "secret" | "cookie",
    given: string | undefined,
    now: number,
  ): Link | undefined {
    const link = this.#links.get(id);
    const right = timingSafeEqual(hash(given ?? ""), link?.[kind] ?? nothing[kind]);
    return right && link && link.until > now ? link : undefined;
  }
}

/** Counts wrong tries in each minute, for one address and for all. */
export class WrongTries {
  #minute = 0;
  #all = 0;
  #each = new Map<string, number>();
  refused = 0;

  blocked(address: string, now: number): boolean {
    this.#turn(now);
    return this.#all >= maxWrongTries || (this.#each.get(address) ?? 0) >= maxWrongTriesOfOne;
  }

  add(address: string, now: number): void {
    this.#turn(now);
    this.#all++;
    this.refused++;
    if (this.#each.has(address) || this.#each.size < maxAddresses)
      this.#each.set(address, (this.#each.get(address) ?? 0) + 1);
  }

  #turn(now: number): void {
    const minute = Math.floor(now / minuteMs);
    if (minute === this.#minute) return;
    this.#minute = minute;
    this.#all = 0;
    this.#each.clear();
  }
}

export const newCookie = () => randomBytes(32).toString("base64url");
export const hashOf = (text: string) => hash(text).toString("base64");
