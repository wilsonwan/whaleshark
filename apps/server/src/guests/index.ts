import type { MemberDoors } from "../hub/member-door.ts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  errorCode,
  maxGuestLinks,
  type GuestLink,
  type Guests as GuestsState,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { DatabaseSync } from "node:sqlite";
import type { Directory } from "../directory.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers } from "../methods.ts";
import { guestsChanged } from "../record/guests.ts";
import type { Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { inPieces, type CopyChange } from "./copy.ts";
import type { Hider } from "./hide.ts";
import { Host, type GuestAnswer } from "./host.ts";
import type { Launcher } from "./launch.ts";
import { localOrigin } from "./local-way.ts";
import { Lending, type LendingOptions } from "./lending.ts";
import { LoanDesk, type LentSession } from "./loan-desk.ts";
import {
  copyOf,
  isOpen,
  linkNotice,
  newestOf,
  type CopyOptions,
  type GuestNotice,
  type OwnCopy,
} from "./own-copy.ts";
import type { Surroundings } from "./places.ts";
import { maxSuggestionsAnHour } from "./program/wire.ts";
import { SetBack } from "./set-back.ts";
import type { WayLauncher } from "./way/launch.ts";
import { Outside } from "./way/outside.ts";
import { wayPlaces } from "./way/places.ts";
import type { AskOutside } from "./way/proof.ts";
import { waySource, type WaySource } from "./way/source.ts";
import { OutsideStore } from "./way/store.ts";
import { GuestStore, lengths, longestWaitMs, type LentFrom, type StoredLink } from "./store.ts";

type GuestHandlers = Pick<
  Handlers,
  | "guests.subscribe"
  | "guests.switch"
  | "guests.outside"
  | "guests.lookAgain"
  | "guests.make"
  | "guests.renew"
  | "guests.stop"
  | "guests.closeSuggestion"
  | "guests.lend"
  | "guests.takeBack"
>;

const hourMs = 60 * 60_000;
/** How long the program stays after the last link ended, to tell the open pages. */
const farewellMs = 1000;
/** The same where people outside are let in, whose certificate and address stand ready then. */
export const outsideFarewellMs = hourMs;
/** A link ends when the computer that lends its session was away for so long. */
export const longestAwayMs = 24 * hourMs;

const notHubText =
  "Only the hub can share sessions with guests. Choose this computer as the hub first.";
const offText = "Guest links are switched off on this computer.";
const goneText = "This guest link has ended.";
const noSessionText = "No such session";
const awayText = "The computer of this session is not connected to the hub now.";
const noComputerText = "This computer has not joined the hub.";
const otherLoanText =
  "The computer lent something else than this link is for. Lend the session again.";
const noLoanText = "This link is not to a session of another computer.";
const lendAgainText = "Lend the session again on its computer to renew this link.";

/** What the part of the server that knows the hub gives to the guests of lent sessions. */
export interface HubForGuests {
  /** The hub that is chosen, or null. */
  readonly id: string | null;
  readonly isHub: boolean;
  /** Whether other computers can join this one. */
  readonly canBeJoined: boolean;
  /** How this computer reaches the hub, once it joined. */
  way: LendingOptions["way"];
  /** The computer whose line in `authorized_keys` this is, while it may use the hub. */
  computerOf: (line: string) => string | undefined;
  isMember: (computer: string) => boolean;
}

export interface GuestsOptions {
  doors?: MemberDoors | undefined;
  db: DatabaseSync;
  directory: Directory;
  checkComputerMove?: (id: string) => void;
  sessions: Pick<Sessions, "check" | "subscribe" | "fetch" | "sharedChanged">;
  /** The folders of a session, and the person's own one. */
  around: (session: string) => Surroundings;
  hider: Hider;
  launcher: Launcher;
  forgetDevice?: () => void;
  outside: { launcher: WayLauncher; source?: WaySource; ask?: AskOutside };
  clock: SessionClock;
  home: string;
  dataDir: string;
  log: (line: string) => void;
  hub: HubForGuests;
  startSsh?: LendingOptions["start"];
  notify: (notice: GuestNotice) => void;
}

interface Live {
  link: StoredLink;
  watching: number;
  source: ({ of: "own" } & Pick<OwnCopy, "rename">) | { of: "lent"; lent: LentSession };
  shown: Pick<OwnCopy, "title" | "copy" | "end">;
}

type Choices = Pick<StoredLink, "session" | "name" | "scope" | "lasts" | "suggest" | "from">;

function outsideNotice(to: "network" | "anyone", by: string | undefined): GuestNotice {
  const whom = to === "anyone" ? "Anyone with a guest link" : "People in your Tailscale network";
  return {
    guest: `outside-${randomUUID().slice(0, 8)}`,
    cause: "guests-on",
    title: "Guest links were opened to the outside",
    text: `${whom} can now watch what a link shows`,
    by,
  };
}

const token = (bytes: number) => randomBytes(bytes).toString("base64url");
const hashOf = (text: string) => createHash("sha256").update(text).digest("base64");
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const dueOf = ({ until, away }: StoredLink): number =>
  away === null ? until : Math.min(until, away + longestAwayMs);

function checkLent({ about }: LentSession, { session, scope, lasts }: Choices): void {
  if (about?.session !== session || about.scope !== scope || about.lasts !== lasts)
    throw new MethodError(errorCode.failed, otherLoanText);
}

/**
 * The links with which guests watch a session each, of this computer or lent by another one, and
 * what this computer lends itself. It decides what a guest may see and makes the copy of it. The
 * program that talks to guests is given that copy and nothing else.
 */
export class Guests {
  readonly #options: GuestsOptions;
  readonly #store: GuestStore;
  readonly #host: Host;
  readonly #outside: Outside;
  readonly #copies: CopyOptions;
  readonly #desk: LoanDesk;
  readonly #lending: Lending;
  readonly #live = new Map<string, Live>();
  readonly #followers = new Set<(state: GuestsState) => void>();
  readonly #setBack = new SetBack();
  #making = 0;
  /** How many wrong keys and secrets came since this was asked the last time. */
  #refused = 0;
  #signedIn = false;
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
        this.#endMoved();
      },
      up: () => {
        this.#endDue();
        for (const live of this.#live.values()) this.#introduce(live);
      },
      answered: (answer) => this.#answered(answer),
      outside: () => this.#outside.origin,
      changed: () => {
        if (this.#host.problem) guestsChanged("failed");
        this.#outside.page(this.#host.up);
        this.#changed();
      },
    });
    const places = wayPlaces(options.dataDir);
    this.#outside = new Outside({
      source: waySource(places.programs),
      ...options.outside,
      store: new OutsideStore(options.db),
      clock: options.clock,
      log: options.log,
      places,
      entrance: (audience) => this.#host.entrance(audience),
      expect: (secret) => this.#host.send({ kind: "number", ...secret }),
      takeTurnedAway: () => this.#host.takeTurnedAway() + this.#takeRefused(),
      moved: () => {
        this.#endMoved();
        this.#host.moved();
      },
      turned: (isOpen) => guestsChanged(isOpen ? "outside-open" : "outside-shut"),
      changed: () => this.#changed(),
    });
    const { directory, sessions, around, hider, clock, log, home, dataDir, hub } = options;
    this.#copies = { directory, sessions, around, hider, clock };
    this.#desk = new LoanDesk({
      doors: options.doors,
      dataDir,
      clock,
      log,
      computerOf: (line) => hub.computerOf(line),
      cleaning: { hider, around: { folders: [], home } },
    });
    this.#lending = new Lending({
      ...this.#copies,
      db: options.db,
      sessions,
      log,
      way: () => hub.way(),
      hub: () => ({ id: hub.id, isHere: hub.isHub }),
      notify: options.notify,
      start: options.startSsh,
      changed: () => this.#changed(),
      sharedChanged: (session) => this.#sharedChanged(session),
    });
  }

  get device() {
    return this.#outside.device;
  }

  /** Call it once the directory holds every session. */
  start(): void {
    this.#options.directory.observeSessions({
      log: this.#options.log,
      removed: (session) => this.#endOf(session),
      changed: (_previous, { id, data }) => {
        if (data.archivedAt != null) return this.#endOf(id);
        this.#endDue();
        for (const { link, source, shown } of this.#live.values())
          if (source.of === "own" && link.session === id && source.rename(data.title))
            this.#host.send({ kind: "title", link: link.id, title: shown.title });
        this.#lending.renamed(id, data.title);
      },
    });
    this.#lending.start();
    this.#outside.begin();
    if (!this.#options.hub.isHub) return this.#useRole();
    for (const { made, away } of this.#store.links()) this.#setBack.saw(Math.max(made, away ?? 0));
    this.#followClock();
    const now = this.#options.clock.now();
    for (const link of this.#store.links())
      if (dueOf(link) <= now || link.origin !== this.#origin || !this.#serve(link))
        this.#store.remove(link.id);
    this.#plan();
    if (this.#live.size) this.#serveOut();
    this.#openDesk();
  }

  /** Ends the program. The links go on after the next start. */
  async stop(): Promise<void> {
    const { clock } = this.#options;
    clock.clearTimeout(this.#expiry);
    clock.clearTimeout(this.#farewell);
    this.#lending.stop();
    const closed = this.#desk.stop();
    for (const { shown } of this.#live.values()) shown.end();
    this.#live.clear();
    this.#outside.stop();
    this.#host.end();
    await closed;
  }

  /** Call it when another hub was chosen, or none. */
  hubChanged(): void {
    this.#lending.hubChanged();
    this.#useRole();
  }

  /** Call it when this computer joined its hub, maybe at another address than before. */
  joined(): void {
    this.#lending.joined();
    this.#changed();
  }

  /** Ends the links to what a computer lent that was removed from this hub. */
  computerRemoved(computer: string): void {
    for (const { link } of this.#live.values())
      if (link.from?.computer === computer) this.#end(link.id);
    this.#desk.remove(computer);
  }

  /**
   * What to tell when a computer says that a link was made to what it lends, in the words of this
   * hub. Undefined when no link uses the loan, and when it was told before.
   */
  noticeOf(computer: string, loan: string): GuestNotice | undefined {
    const notice = this.#desk.lent({ computer, loan })?.tell();
    if (!notice) return undefined;
    for (const { link } of this.#live.values())
      if (link.from?.computer === computer && link.from.loan === loan) this.#store.told(link.id);
    return notice;
  }

  /** Whether a link lets someone suggest a message to the session. */
  hearsGuests(session: string): boolean {
    return [...this.#live.values()].some(({ link }) => link.session === session && link.suggest);
  }

  shared(session: string): { links: number; watching: number } | undefined {
    const { links, watching } = this.#lending.shared(session);
    const of = [...this.#live.values()].filter(
      ({ link, source }) => source.of === "own" && link.session === session,
    );
    if (!of.length && !links) return undefined;
    return {
      links: links + of.length,
      watching: of.reduce((sum, live) => sum + live.watching, watching),
    };
  }

  /** A computer that is not the hub any more has no guests. */
  #useRole(): void {
    if (!this.#options.hub.isHub) this.#switchOff();
    this.#openDesk();
    this.#changed();
  }

  #openDesk(): void {
    const { isHub, canBeJoined } = this.#options.hub;
    void this.#desk.open(isHub && canBeJoined);
  }

  /** Waits until the directory passed on the change that this may come from. */
  #sharedChanged(session: string): void {
    queueMicrotask(() => this.#options.sessions.sharedChanged(session));
  }

  get #state(): GuestsState {
    const closed = this.#closed();
    const loans = this.#lending.state;
    return {
      on: this.#store.active && this.#options.hub.isHub,
      ...(closed && { closed }),
      links: [...this.#live.values()].map((live) => this.#shown(live)),
      ...(this.#options.hub.isHub && { outside: this.#outside.state }),
      ...(loans && { loans }),
    };
  }

  #closed(): string | undefined {
    return this.#options.hub.isHub ? this.#options.launcher.problem() : notHubText;
  }

  #shown({ link, watching, source }: Live): GuestLink {
    const suggestion = this.#store.suggestion(link.id);
    const isAway = source.of === "lent" && !source.lent.isHere;
    const problem = this.#host.problem ?? this.#outside.problem ?? (isAway ? awayText : undefined);
    return {
      id: link.id,
      session: link.session,
      ...(link.from && { from: link.from }),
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

  deviceChanged() {
    if (this.#followers.size && this.#outside.state.signedIn !== this.#signedIn) this.#changed();
  }

  #changed(): void {
    if (!this.#followers.size) return;
    const state = this.#state;
    this.#signedIn = !!state.outside?.signedIn;
    for (const follower of this.#followers) follower(state);
  }

  #get(id: string): Live {
    const live = this.#live.get(id);
    if (!live) throw new MethodError(errorCode.notFound, goneText);
    return live;
  }

  #checkOn(): void {
    if (!this.#options.hub.isHub) throw new MethodError(errorCode.notAllowed, notHubText);
    if (!this.#store.active) throw new MethodError(errorCode.notAllowed, offText);
  }

  #checkSession({ session, from }: Choices): void {
    const { sessions, directory, hub } = this.#options;
    if (from) {
      if (!hub.isMember(from.computer)) throw new MethodError(errorCode.notFound, noComputerText);
      return;
    }
    sessions.check(session);
    this.#options.checkComputerMove?.(session);
    if (!isOpen(directory, session)) throw new MethodError(errorCode.notFound, noSessionText);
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

  async #make(params: Choices, replaced?: string): Promise<Result<"guests.make">> {
    const check = () => {
      this.#checkOn();
      this.#checkSession(params);
      if (replaced === undefined) this.#checkRoom(params.name);
      else this.#get(replaced);
    };
    check();
    this.#making++;
    let lent: LentSession | undefined;
    try {
      const problem = (await this.#host.ready()) ?? (await this.#outside.ready());
      check();
      if (problem) throw new MethodError(errorCode.failed, problem);
      if (params.from) {
        lent = this.#desk.borrow(params.from, { ...params, told: false });
        const missing = await this.#desk.firstOf(lent);
        check();
        if (missing) throw new MethodError(errorCode.failed, missing);
        checkLent(lent, params);
      }
      const made = this.#add(params, replaced, lent);
      lent = undefined;
      return made;
    } finally {
      lent?.end();
      this.#making--;
      this.#rest();
    }
  }

  #add(
    params: Choices,
    replaced: string | undefined,
    lent: LentSession | undefined,
  ): Result<"guests.make"> {
    const { clock, notify, sessions } = this.#options;
    this.#followClock();
    const now = clock.now();
    const secret = token(32);
    const before = replaced === undefined ? undefined : this.#get(replaced).link;
    const link: StoredLink = {
      ...params,
      id: token(12),
      after: before
        ? before.after
        : params.scope === "all" || lent
          ? 0
          : newestOf(sessions, params.session),
      made: now,
      until: now + Math.min(lengths[params.lasts], lent?.about?.left ?? Infinity),
      away: null,
      told: lent?.isTold ?? false,
      secret: hashOf(secret),
      key: null,
      origin: this.#origin,
      opened: null,
      seen: null,
    };
    if (before) this.#end(before.id);
    this.#store.add(link);
    const live = this.#serve(link, lent);
    if (!live) {
      this.#store.remove(link.id);
      throw new MethodError(errorCode.notFound, noSessionText);
    }
    this.#introduce(live);
    this.#plan();
    guestsChanged("made");
    if (!lent) {
      notify(linkNotice(link.id, link, live.shown.title));
      this.#sharedChanged(link.session);
    }
    this.#changed();
    const address = `${link.origin}/#${link.id}.${secret}`;
    return { link: this.#shown(live), address };
  }

  /** Copies the session of a link and follows it. Undefined when there is no such session. */
  #serve(link: StoredLink, borrowed?: LentSession): Live | undefined {
    const live = link.from ? this.#serveLent(link, link.from, borrowed) : this.#serveOwn(link);
    if (live) this.#live.set(link.id, live);
    return live;
  }

  #serveOwn(link: StoredLink): Live | undefined {
    const own = copyOf(
      this.#copies,
      link,
      (change) => this.#pass(link.id, change),
      () => this.#replace(link.id),
    );
    return own && { link, watching: 0, source: { of: "own", rename: own.rename }, shown: own };
  }

  #serveLent(stored: StoredLink, from: LentFrom, borrowed?: LentSession): Live | undefined {
    const { hub } = this.#options;
    if (!hub.isMember(from.computer)) return undefined;
    const lent = borrowed ?? this.#desk.borrow(from, stored);
    if (lent.isOver) return undefined;
    const link = { ...stored, away: this.#awayOf(stored, lent.isHere) };
    lent.events = {
      copied: () => this.#replace(link.id),
      items: (change) => this.#pass(link.id, change),
      title: () => {
        if (this.#isLive(link.id))
          this.#host.send({ kind: "title", link: link.id, title: lent.title });
      },
      here: () => {
        if (!this.#isLive(link.id)) return;
        const live = this.#get(link.id);
        live.link = { ...live.link, away: this.#awayOf(live.link, lent.isHere) };
        this.#host.send({ kind: "away", link: link.id, away: !lent.isHere });
        this.#changed();
      },
      over: () => this.#end(link.id),
    };
    return { link, watching: 0, source: { of: "lent", lent }, shown: lent };
  }

  #awayOf({ id, away }: StoredLink, isHere: boolean): number | null {
    const since = isHere ? null : (away ?? this.#options.clock.now());
    if (since !== away) this.#store.away(id, since);
    return since;
  }

  /** Ends what is over by now, so that nothing of a session goes to a guest after its end. */
  #isLive(link: string): boolean {
    this.#endDue();
    return this.#live.has(link);
  }

  #replace(link: string): void {
    if (!this.#isLive(link)) return;
    const { copy } = this.#get(link).shown;
    this.#host.send({ kind: "copy", link, copy: copy.name });
    this.#pass(link, copy.all);
    this.#host.send({ kind: "copied", link });
  }

  #pass(link: string, change: CopyChange): void {
    if (!this.#isLive(link)) return;
    for (const piece of inPieces(change)) this.#host.send({ kind: "items", link, ...piece });
  }

  /** Tells a program that just started everything about a link. */
  #introduce({ link, source, shown: { title, copy } }: Live): void {
    this.#host.send({
      kind: "link",
      link: {
        id: link.id,
        secret: link.secret,
        key: link.key,
        origin: link.origin,
        until: link.until,
        title,
        suggest: link.suggest,
        copy: copy.name,
        away: source.of === "lent" && !source.lent.isHere,
      },
    });
    this.#pass(link.id, copy.all);
  }

  #end(id: string): void {
    const live = this.#live.get(id);
    if (!live) return;
    this.#live.delete(id);
    live.shown.end();
    this.#store.remove(id);
    this.#host.stop(id);
    guestsChanged("ended");
    if (live.source.of === "own") this.#sharedChanged(live.link.session);
    this.#plan();
    this.#rest();
    this.#changed();
  }

  #endOf(session: string): void {
    this.#lending.endOf(session);
    for (const { link } of this.#live.values())
      if (!link.from && link.session === session) this.#end(link.id);
  }

  #switchOff(): void {
    if (this.#store.active) this.#store.active = false;
    if (this.#outside.to !== "here") this.#outside.choose("here");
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
    this.#farewell = clock.setTimeout(
      () => {
        if (this.#live.size || this.#making) return;
        this.#outside.rest();
        this.#host.end();
      },
      this.#outside.to === "here" ? farewellMs : outsideFarewellMs,
    );
  }

  /** Runs what guests need, also those from outside where a person let them in. */
  #serveOut(): void {
    this.#host.want();
    this.#outside.want();
    this.#rest();
  }

  #takeRefused(): number {
    const count = this.#refused;
    this.#refused = 0;
    return count;
  }

  #plan(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#expiry);
    const next = Math.min(...[...this.#live.values()].map(({ link }) => dueOf(link)));
    if (next === Infinity) return;
    const left = Math.min(Math.max(next - clock.now(), 0), longestWaitMs);
    this.#expiry = clock.setTimeout(() => {
      this.#endDue();
      this.#plan();
    }, left);
  }

  /** Moves every end back when the clock was set back, so that no link lasts longer. */
  #followClock(): void {
    const ms = this.#setBack.by(this.#options.clock.now());
    if (!ms) return;
    this.#store.setBack(ms);
    for (const live of this.#live.values()) {
      const { made, until, away } = live.link;
      live.link = {
        ...live.link,
        made: made - ms,
        until: until - ms,
        away: away === null ? null : away - ms,
      };
    }
    if (this.#live.size) this.#changed();
  }

  /** The address of the page now. */
  get #origin(): string {
    return this.#outside.origin ?? localOrigin(this.#store.port);
  }

  /** Ends the links that were made for another address of the page. */
  #endMoved(): void {
    for (const { link } of this.#live.values())
      if (link.origin !== this.#origin) this.#end(link.id);
  }

  #endDue(): void {
    this.#followClock();
    const now = this.#options.clock.now();
    for (const { link } of this.#live.values()) if (dueOf(link) <= now) this.#end(link.id);
  }

  #answered(answer: GuestAnswer): void {
    if (answer.kind === "refused") {
      this.#refused += answer.count;
      return guestsChanged("refused", answer.count);
    }
    const live = this.#live.get(answer.link);
    if (!live) return;
    const { link } = live;
    const now = this.#options.clock.now();
    switch (answer.kind) {
      case "opened": {
        const ok = this.#store.open(link.id, answer.key, now);
        if (ok) {
          live.link = { ...link, key: answer.key, opened: now, seen: now };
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
        if (live.source.of === "lent") live.source.lent.watching = answer.count;
        else this.#sharedChanged(link.session);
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
      const state = this.#state;
      this.#signedIn = !!state.outside?.signedIn;
      return state;
    },
    "guests.switch": ({ on, by }) => {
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
          by,
        });
      } else if (this.#store.active) {
        this.#switchOff();
        guestsChanged("off");
      }
      this.#changed();
      return {};
    },
    "guests.outside": ({ to, name, forget, by }) => {
      if (to !== "here") this.#checkOn();
      else if (!this.#options.hub.isHub) throw new MethodError(errorCode.notAllowed, notHubText);
      const before = this.#outside.to;
      if (forget) {
        this.#outside.leave();
        this.#options.forgetDevice?.();
      } else this.#outside.choose(to, name);
      this.#rest();
      if (to !== "here") this.#serveOut();
      if (to !== before) {
        guestsChanged(to === "here" ? "inside" : "outside");
        if (to !== "here") this.#options.notify(outsideNotice(to, by));
      }
      this.#changed();
      return {};
    },
    "guests.lookAgain": () => {
      this.#checkOn();
      if (this.#outside.to === "here") return {};
      this.#outside.lookAgain();
      this.#serveOut();
      return {};
    },
    "guests.make": ({ files, from, ...params }: ParsedParams<"guests.make">) => {
      if (files)
        throw new MethodError(
          errorCode.notAllowed,
          "Guests cannot be shown changes and files yet.",
        );
      return this.#make({ ...params, from: from ?? null });
    },
    "guests.renew": ({ link, loan }) => {
      const { session, name, scope, lasts, suggest, from } = this.#get(link).link;
      if (from ? loan === undefined : loan !== undefined)
        throw new MethodError(errorCode.notAllowed, from ? lendAgainText : noLoanText);
      const next: LentFrom | null = from && { computer: from.computer, loan: loan! };
      return this.#make({ session, name, scope, lasts, suggest, from: next }, link);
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
    "guests.lend": (params) => this.#lending.lend(params),
    "guests.takeBack": ({ loan }) => {
      this.#lending.takeBack(loan);
      return {};
    },
  };
}
