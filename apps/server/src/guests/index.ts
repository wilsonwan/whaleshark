import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  errorCode,
  maxGuestLinks,
  maxNoticeTitleLength,
  maxSessionLineLength,
  type GuestLink,
  type Guests as GuestsState,
  type Notification,
  type ParsedParams,
  type Result,
  type TimelineItem,
} from "@whaleshark/protocol";
import type { DatabaseSync } from "node:sqlite";
import type { Directory } from "../directory.ts";
import { visibleLine } from "../hub/notice.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers } from "../methods.ts";
import { guestsChanged } from "../record/guests.ts";
import type { Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { GuestCopy, inPieces } from "./copy.ts";
import type { Hider } from "./hide.ts";
import { Host, type GuestAnswer } from "./host.ts";
import type { Launcher } from "./launch.ts";
import { withoutPlaces, type Surroundings } from "./places.ts";
import { maxCopyItems, maxSuggestionsAnHour } from "./program/wire.ts";
import { GuestStore, lengths, type StoredLink } from "./store.ts";

type GuestHandlers = Pick<
  Handlers,
  | "guests.subscribe"
  | "guests.switch"
  | "guests.make"
  | "guests.renew"
  | "guests.stop"
  | "guests.closeSuggestion"
>;

const hourMs = 60 * 60_000;
/** A live answer reaches guests this often, and a long one less often. */
const quickMs = 200;
const slowMs = 1000;
const longText = 8 * 1024;
/** How long the program stays after the last link ended, to tell the open pages. */
const farewellMs = 1000;
const longestTimer = 2 ** 31 - 1;

const notHubText =
  "Only the hub can share sessions with guests. Choose this computer as the hub first.";
const offText = "Guest links are switched off on this computer.";
const goneText = "This guest link has ended.";
const noSessionText = "No such session";
const spans = { hour: "an hour", day: "a day", week: "a week" } as const;

export type GuestNotice = Pick<Notification, "guest" | "cause" | "title" | "text">;

export interface GuestsOptions {
  db: DatabaseSync;
  directory: Directory;
  sessions: Pick<Sessions, "check" | "subscribe" | "fetch" | "sharedChanged">;
  /** The folders of a session, and the person's own one. */
  around: (session: string) => Surroundings;
  hider: Hider;
  launcher: Launcher;
  clock: SessionClock;
  home: string;
  log: (line: string) => void;
  isHub: () => boolean;
  notify: (notice: GuestNotice) => void;
}

interface Live {
  link: StoredLink;
  title: string;
  watching: number;
  copy: GuestCopy;
  /** Later versions of items that no guest was sent yet. */
  waiting: Map<string, TimelineItem>;
  timer: unknown;
  end: () => void;
}

const token = (bytes: number) => randomBytes(bytes).toString("base64url");
const hashOf = (text: string) => createHash("sha256").update(text).digest("base64");
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The links with which guests watch a session each. It decides what a guest may see and makes the
 * copy of it. The program that talks to guests is given that copy and nothing else.
 */
export class Guests {
  readonly #options: GuestsOptions;
  readonly #store: GuestStore;
  readonly #host: Host;
  readonly #live = new Map<string, Live>();
  readonly #followers = new Set<(state: GuestsState) => void>();
  #making = 0;
  #expiry: unknown;
  #farewell: unknown;

  constructor(options: GuestsOptions) {
    this.#options = options;
    this.#store = new GuestStore(options.db);
    this.#host = new Host({
      launcher: options.launcher,
      clock: options.clock,
      log: options.log,
      home: options.home,
      port: () => this.#store.port,
      listening: (port) => {
        if (port !== this.#store.port) this.#store.port = port;
      },
      up: () => {
        for (const live of this.#live.values()) this.#introduce(live);
      },
      answered: (answer) => this.#answered(answer),
      changed: () => {
        if (this.#host.problem) guestsChanged("failed");
        this.#changed();
      },
    });
  }

  /** Call it once the directory holds every session. */
  start(): void {
    this.#options.directory.observeSessions({
      log: this.#options.log,
      removed: (session) => this.#endOf(session),
      changed: (_previous, { id, data }) => {
        if (data.archivedAt != null) return this.#endOf(id);
        for (const live of this.#live.values())
          if (live.link.session === id) this.#name(live, data.title);
      },
    });
    const now = this.#options.clock.now();
    if (!this.#options.isHub()) return this.hubChanged();
    for (const link of this.#store.links())
      if (link.until <= now || !this.#serve(link)) this.#store.remove(link.id);
    this.#plan();
    if (this.#live.size) this.#host.want();
  }

  /** Ends the program. The links go on after the next start. */
  stop(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#expiry);
    clock.clearTimeout(this.#farewell);
    for (const live of this.#live.values()) this.#leave(live);
    this.#live.clear();
    this.#host.end();
  }

  /** A computer that is not the hub any more has no guests. */
  hubChanged(): void {
    if (!this.#options.isHub()) this.#switchOff();
    this.#changed();
  }

  shared(session: string): { links: number; watching: number } | undefined {
    const of = [...this.#live.values()].filter(({ link }) => link.session === session);
    if (!of.length) return undefined;
    return { links: of.length, watching: of.reduce((sum, { watching }) => sum + watching, 0) };
  }

  /** Waits until the directory passed on the change that this may come from. */
  #sharedChanged(session: string): void {
    queueMicrotask(() => this.#options.sessions.sharedChanged(session));
  }

  get #state(): GuestsState {
    const closed = this.#closed();
    return {
      on: this.#store.active && this.#options.isHub(),
      ...(closed && { closed }),
      links: [...this.#live.values()].map((live) => this.#shown(live)),
    };
  }

  #closed(): string | undefined {
    return this.#options.isHub() ? this.#options.launcher.problem() : notHubText;
  }

  #shown({ link, watching }: Live): GuestLink {
    const suggestion = this.#store.suggestion(link.id);
    const { problem } = this.#host;
    return {
      id: link.id,
      session: link.session,
      name: link.name,
      scope: link.scope,
      lasts: link.lasts,
      suggest: link.suggest,
      madeAt: link.made,
      until: link.until,
      openedAt: link.opened,
      lastSeenAt: link.seen,
      watching,
      ...(problem && { problem }),
      ...(suggestion && { suggestion }),
    };
  }

  #changed(): void {
    if (!this.#followers.size) return;
    const state = this.#state;
    for (const follower of this.#followers) follower(state);
  }

  #get(id: string): Live {
    const live = this.#live.get(id);
    if (!live) throw new MethodError(errorCode.notFound, goneText);
    return live;
  }

  #checkOn(): void {
    if (!this.#options.isHub()) throw new MethodError(errorCode.notAllowed, notHubText);
    if (!this.#store.active) throw new MethodError(errorCode.notAllowed, offText);
  }

  #checkSession(session: string): void {
    this.#options.sessions.check(session);
    const data = this.#options.directory.get("session", session)?.data;
    if (!data || data.archivedAt != null) throw new MethodError(errorCode.notFound, noSessionText);
  }

  #checkRoom(name: string): void {
    if (this.#live.size >= maxGuestLinks)
      throw new MethodError(
        errorCode.limitReached,
        `There are ${maxGuestLinks} guest links already. Stop one first.`,
      );
    if ([...this.#live.values()].some(({ link }) => sameName(link.name, name)))
      throw new MethodError(errorCode.conflict, `${name} has a guest link already.`);
  }

  async #make(
    params: Pick<StoredLink, "session" | "name" | "scope" | "lasts" | "suggest">,
    replaced?: string,
  ): Promise<Result<"guests.make">> {
    const check = () => {
      this.#checkOn();
      this.#checkSession(params.session);
      if (replaced === undefined) this.#checkRoom(params.name);
      else this.#get(replaced);
    };
    check();
    this.#making++;
    try {
      const problem = await this.#host.ready();
      check();
      if (problem) throw new MethodError(errorCode.failed, problem);
      return this.#add(params, replaced);
    } finally {
      this.#making--;
      this.#rest();
    }
  }

  #add(
    params: Pick<StoredLink, "session" | "name" | "scope" | "lasts" | "suggest">,
    replaced: string | undefined,
  ): Result<"guests.make"> {
    const { clock, notify } = this.#options;
    const now = clock.now();
    const secret = token(32);
    const before = replaced === undefined ? undefined : this.#get(replaced).link;
    const link: StoredLink = {
      ...params,
      id: token(12),
      after: before ? before.after : params.scope === "all" ? 0 : this.#newest(params.session),
      made: now,
      until: now + lengths[params.lasts],
      secret: hashOf(secret),
      cookie: null,
      opened: null,
      seen: null,
    };
    if (before) this.#end(before.id);
    this.#store.add(link);
    const live = this.#serve(link);
    if (!live) {
      this.#store.remove(link.id);
      throw new MethodError(errorCode.notFound, noSessionText);
    }
    this.#introduce(live);
    this.#plan();
    guestsChanged("made");
    const about = live.title ? `“${live.title}”` : "a session without a title";
    notify({
      guest: link.id,
      cause: "guest-link",
      title: visibleLine(`A guest link was made for ${link.name}`, maxNoticeTitleLength),
      text: visibleLine(`For ${spans[link.lasts]}, for ${about}`, maxSessionLineLength),
    });
    this.#sharedChanged(link.session);
    this.#changed();
    const address = `http://127.0.0.1:${this.#store.port}/#${link.id}.${secret}`;
    return { link: this.#shown(live), address };
  }

  #newest(session: string): number {
    const { result, unsubscribe } = this.#options.sessions.subscribe({ session }, () => {});
    unsubscribe();
    return result.seq;
  }

  /** Copies the session of a link and follows it. Undefined when there is no such session. */
  #serve(link: StoredLink): Live | undefined {
    const { sessions, directory, around, hider, clock } = this.#options;
    const { session } = link;
    const data = directory.get("session", session)?.data;
    if (!data || data.archivedAt != null) return undefined;
    const waiting = new Map<string, TimelineItem>();
    const { result, unsubscribe } = sessions.subscribe({ session }, ({ items }) => {
      for (const item of items) if (item.seq > link.after) waiting.set(item.id, item);
      if (!waiting.size || live.timer !== undefined) return;
      const isLong = items.some((item) => item.kind === "agent" && item.text.length > longText);
      live.timer = clock.setTimeout(
        () => {
          live.timer = undefined;
          this.#pass(live);
        },
        isLong ? slowMs : quickMs,
      );
    });
    const items = [...result.items];
    for (let { older } = result; older && items.length < maxCopyItems;) {
      const before = items.reduce((least, { seq }) => Math.min(least, seq), Infinity);
      if (before <= link.after) break;
      const page = sessions.fetch({ session, before });
      if (!page.items.length) break;
      items.push(...page.items);
      ({ older } = page);
    }
    const copy = new GuestCopy({ around: () => around(session), hider, after: link.after });
    copy.take(items);
    const live: Live = {
      link,
      title: this.#clean(session, data.title),
      watching: 0,
      copy,
      waiting,
      timer: undefined,
      end: unsubscribe,
    };
    this.#live.set(link.id, live);
    return live;
  }

  #clean(session: string, title: string): string {
    const { around, hider } = this.#options;
    return visibleLine(withoutPlaces(hider.hide(title), around(session)), 200) ?? "";
  }

  #name(live: Live, given: string): void {
    const title = this.#clean(live.link.session, given);
    if (title === live.title) return;
    live.title = title;
    this.#host.send({ kind: "title", link: live.link.id, title });
  }

  #pass(live: Live): void {
    const change = live.copy.take([...live.waiting.values()]);
    live.waiting.clear();
    if (!change.items.length) return;
    for (const piece of inPieces(change))
      this.#host.send({ kind: "items", link: live.link.id, ...piece });
  }

  /** Tells a program that just started everything about a link. */
  #introduce({ link, title, copy }: Live): void {
    this.#host.send({
      kind: "link",
      link: {
        id: link.id,
        secret: link.secret,
        cookie: link.cookie,
        until: link.until,
        title,
        suggest: link.suggest,
        copy: copy.name,
      },
    });
    for (const piece of inPieces(copy.all))
      this.#host.send({ kind: "items", link: link.id, ...piece });
  }

  #leave(live: Live): void {
    live.end();
    this.#options.clock.clearTimeout(live.timer);
  }

  #end(id: string): void {
    const live = this.#live.get(id);
    if (!live) return;
    this.#live.delete(id);
    this.#leave(live);
    this.#store.remove(id);
    this.#host.stop(id);
    guestsChanged("ended");
    this.#sharedChanged(live.link.session);
    this.#plan();
    this.#rest();
    this.#changed();
  }

  #endOf(session: string): void {
    for (const { link } of this.#live.values()) if (link.session === session) this.#end(link.id);
  }

  #switchOff(): void {
    if (this.#store.active) this.#store.active = false;
    for (const link of this.#store.links()) {
      if (this.#live.has(link.id)) this.#end(link.id);
      else this.#store.remove(link.id);
    }
  }

  /** Lets the program go once nobody can be a guest. */
  #rest(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#farewell);
    if (this.#live.size || this.#making) return;
    this.#farewell = clock.setTimeout(() => {
      if (!this.#live.size && !this.#making) this.#host.end();
    }, farewellMs);
  }

  #plan(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#expiry);
    const next = Math.min(...[...this.#live.values()].map(({ link }) => link.until));
    if (next === Infinity) return;
    const left = Math.min(Math.max(next - clock.now(), 0), longestTimer);
    this.#expiry = clock.setTimeout(() => {
      for (const { link } of this.#live.values()) if (link.until <= clock.now()) this.#end(link.id);
      this.#plan();
    }, left);
  }

  #answered(answer: GuestAnswer): void {
    if (answer.kind === "refused") return guestsChanged("refused", answer.count);
    const live = this.#live.get(answer.link);
    if (!live) return;
    const { link } = live;
    const now = this.#options.clock.now();
    switch (answer.kind) {
      case "opened": {
        const ok = this.#store.open(link.id, answer.cookie, now);
        if (ok) {
          live.link = { ...link, cookie: answer.cookie, opened: now, seen: now };
          this.#store.saw(link.id, now);
          guestsChanged("opened");
        }
        this.#host.send({ kind: "opened", link: link.id, ok });
        break;
      }
      case "watching":
        if (live.watching === answer.count) return;
        live.watching = answer.count;
        live.link = { ...link, seen: now };
        this.#store.saw(link.id, now);
        this.#sharedChanged(link.session);
        break;
      case "suggestion":
        this.#host.send({
          kind: "suggested",
          link: link.id,
          answer: this.#suggested(link, answer.text, now),
        });
        break;
    }
    this.#changed();
  }

  #suggested(link: StoredLink, given: string, at: number): "taken" | "waiting" | "limit" {
    if (!link.suggest) return "limit";
    if (this.#store.suggestion(link.id)) return "waiting";
    if (this.#store.suggestedSince(link.id, at - hourMs) >= maxSuggestionsAnHour) return "limit";
    const text = given
      .replace(/[\p{Cc}\p{Bidi_Control}\p{Cs}]/gu, (one) =>
        one === "\n" || one === "\t" ? one : "",
      )
      .trim();
    if (!text) return "limit";
    this.#store.suggest(link.id, { id: token(12), text, at });
    return "taken";
  }

  readonly handlers: GuestHandlers = {
    "guests.subscribe": (_params, call) => {
      const follower = (state: GuestsState) => call.sendEvent("guests.changed", state);
      call.subscribe("guests", () => this.#followers.delete(follower));
      this.#followers.add(follower);
      return this.#state;
    },
    "guests.switch": ({ on }) => {
      if (on) {
        const closed = this.#closed();
        if (closed) throw new MethodError(errorCode.notAllowed, closed);
        if (this.#store.active) return {};
        this.#store.active = true;
        guestsChanged("on");
        this.#options.notify({
          guest: `switch-${randomUUID().slice(0, 8)}`,
          cause: "guests-on",
          title: "Guest links were switched on",
          text: "Sessions on this computer can now be shared with guests",
        });
      } else if (this.#store.active) {
        this.#switchOff();
        guestsChanged("off");
      }
      this.#changed();
      return {};
    },
    "guests.make": ({ files, ...params }: ParsedParams<"guests.make">) => {
      if (files)
        throw new MethodError(
          errorCode.notAllowed,
          "Guests cannot be shown changes and files yet.",
        );
      return this.#make(params);
    },
    "guests.renew": ({ link }) => {
      const { session, name, scope, lasts, suggest } = this.#get(link).link;
      return this.#make({ session, name, scope, lasts, suggest }, link);
    },
    "guests.stop": ({ link }) => {
      this.#get(link);
      this.#end(link);
      return {};
    },
    "guests.closeSuggestion": ({ link, suggestion }) => {
      if (!this.#store.closeSuggestion(this.#get(link).link.id, suggestion))
        throw new MethodError(errorCode.notFound, "This suggestion was closed already.");
      this.#changed();
      return {};
    },
  };
}
