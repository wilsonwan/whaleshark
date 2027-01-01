import type { Duplex } from "node:stream";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { LineReader } from "../hub/mcp-requests.ts";
import { endOnEof, MemberDoor, type MemberDoors, type Caller } from "../hub/member-door.ts";
import { guestsSocketName } from "../hub/program.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import type { CopyChange } from "./copy.ts";
import { cleanTitle, LentCopy, type Cleaning } from "./lent-copy.ts";
import {
  maxLoanLineBytes,
  maxWanted,
  readSent,
  silentMs,
  stalledMs,
  type LoanSent,
  type LoanWant,
} from "./loan-wire.ts";
import { linkNotice, type GuestNotice } from "./own-copy.ts";
import { ComputerLimits } from "./share.ts";
import type { LentFrom, StoredLink } from "./store.ts";

/** What each computer may send at once and in every second. The rest waits at the computer. */
export const burstBytes = 4 * 1024 * 1024;
export const bytesPerSecond = 512 * 1024;
/** How long a new link waits for the first copy. */
export const firstCopyMs = 15_000;
/** How often it is looked whether a computer on the line may still use the hub. */
export const knownMs = 20_000;

const silentText =
  "The computer of this session did not send it. Check that it is on, then try again.";
const takenText = "Another guest link uses what this computer lent. Lend the session again.";

export type LentAbout = Pick<
  Extract<LoanSent, { is: "copy" }>,
  "session" | "scope" | "lasts" | "left"
>;

export interface LentEvents {
  /** There is another copy than before, with all that the computer has. */
  copied: () => void;
  items: (change: CopyChange) => void;
  title: () => void;
  /** The computer came or went. */
  here: () => void;
  /** The computer does not lend it any more. */
  over: () => void;
}

/** What this hub knows of the link that borrows a session. */
export type Borrower = Pick<StoredLink, "name" | "lasts" | "told">;

/** One session of another computer, for one link of this hub. */
export class LentSession {
  readonly from: LentFrom;
  readonly #borrower: Borrower;
  readonly #cleaning: Cleaning;
  readonly #giveBack: () => void;
  readonly #sync: () => void;
  events: LentEvents | undefined;
  about: LentAbout | undefined;
  title = "";
  copy: LentCopy;
  isHere = false;
  isOver = false;
  #isTold: boolean;
  #next: LentCopy | undefined;
  #watching = 0;
  #settle!: (problem: string | undefined) => void;
  /** Resolves once the first copy is whole, or with why there is none, in words for the person. */
  readonly first = new Promise<string | undefined>((resolve) => (this.#settle = resolve));

  constructor(
    { from, borrower }: { from: LentFrom; borrower: Borrower },
    cleaning: Cleaning,
    giveBack: () => void,
    sync: () => void,
  ) {
    this.from = from;
    this.#borrower = borrower;
    this.#isTold = borrower.told;
    this.#cleaning = cleaning;
    this.#giveBack = giveBack;
    this.#sync = sync;
    this.copy = new LentCopy("", cleaning);
  }

  get isTold(): boolean {
    return this.#isTold;
  }

  /** The notice of the link in the words of this hub, once. */
  tell(): GuestNotice | undefined {
    if (this.#isTold) return undefined;
    this.#isTold = true;
    return linkNotice(this.from.loan, this.#borrower, this.title);
  }

  get watching(): number {
    return this.#watching;
  }

  set watching(count: number) {
    if (this.#watching === count) return;
    this.#watching = count;
    this.#sync();
  }

  /** The computer ends the loan when it hears that no link uses it any more. */
  end(): void {
    this.events = undefined;
    this.#settle(overText);
    this.#giveBack();
  }

  fail(why: string): void {
    this.#settle(why);
  }

  /** Takes a message, and gives false for one that does not belong here. */
  take(message: Exclude<LoanSent, { is: "here" }>): boolean {
    switch (message.is) {
      case "copy": {
        if (this.#next) return false;
        const { session, scope, lasts, left } = message;
        this.about ??= { session, scope, lasts, left };
        this.#next =
          this.copy.theirs === message.name
            ? this.copy
            : new LentCopy(message.name, this.#cleaning);
        this.#name(message.title);
        return true;
      }
      case "items": {
        if (!this.#next) return true;
        const change = this.#next.take(message);
        if (this.#next === this.copy && change.items.length) this.events?.items(change);
        return true;
      }
      case "copied": {
        if (this.isHere) return false;
        if (!this.#next) return true;
        const isAnother = this.#next !== this.copy;
        this.copy = this.#next;
        this.isHere = true;
        this.#settle(undefined);
        if (isAnother) this.events?.copied();
        this.events?.here();
        return true;
      }
      case "title":
        if (this.#next) this.#name(message.title);
        return true;
      case "over": {
        this.isOver = true;
        this.fail(overText);
        this.events?.over();
        return true;
      }
    }
  }

  gone(): void {
    this.#next = undefined;
    if (!this.isHere) return;
    this.isHere = false;
    this.events?.here();
  }

  #name(given: string): void {
    const title = cleanTitle(given, this.#cleaning);
    if (title === this.title) return;
    this.title = title;
    this.events?.title();
  }
}

const overText = "The computer does not lend this session any more. Lend it again.";

export interface LoanDeskOptions {
  doors?: MemberDoors | undefined;
  dataDir: string;
  clock: SessionClock;
  log: (line: string) => void;
  /** The computer whose line in `authorized_keys` this is, while it may use the hub. */
  computerOf: (line: string) => string | undefined;
  cleaning: Cleaning;
}

/** Where the computers that joined hand in the copies of what they lend. */
export class LoanDesk {
  readonly #options: LoanDeskOptions;
  readonly #door: MemberDoor;
  readonly #lenders = new Map<string, Lender>();
  readonly #lent = new Map<string, Map<string, LentSession>>();
  /** Kept when a line ends, so that a new line brings no new share. */
  readonly #limits = new Map<string, ComputerLimits>();

  constructor(options: LoanDeskOptions) {
    this.#options = options;
    const { dataDir, clock, log, computerOf } = options;
    this.#door = new MemberDoor({
      doors: options.doors,
      path: join(dataDir, guestsSocketName),
      clock,
      log,
      computerOf,
      offers: "Links to sessions of other computers",
      accept: (caller) => this.#accept(caller),
    });
  }

  /** Open it once every link is known: a computer ends each loan that the hub does not name. */
  open(isOpen: boolean): Promise<void> {
    if (!isOpen) for (const lender of this.#lenders.values()) lender.leave();
    return this.#door.open(isOpen);
  }

  /** Leaves the loans as they are, for the next start. */
  stop(): Promise<void> {
    for (const lender of this.#lenders.values()) lender.end();
    return this.#door.open(false);
  }

  lent({ computer, loan }: LentFrom): LentSession | undefined {
    return this.#lent.get(computer)?.get(loan);
  }

  borrow(from: LentFrom, borrower: Borrower): LentSession {
    const { computer, loan } = from;
    const all = this.#lent.get(computer) ?? new Map<string, LentSession>();
    if (all.has(loan)) throw new MethodError(errorCode.conflict, takenText);
    if (all.size >= maxWanted)
      throw new MethodError(errorCode.limitReached, "Too many links are being made. Try again.");
    const sync = () => this.#lenders.get(computer)?.sync();
    const lent = new LentSession(
      { from, borrower },
      this.#options.cleaning,
      () => {
        if (all.get(loan) === lent) all.delete(loan);
        if (!all.size && this.#lent.get(computer) === all) this.#lent.delete(computer);
        sync();
      },
      sync,
    );
    this.#lent.set(computer, all.set(loan, lent));
    sync();
    return lent;
  }

  /** Waits for the first copy, and gives why there is none. */
  async firstOf(lent: LentSession): Promise<string | undefined> {
    const { clock } = this.#options;
    const late = clock.setTimeout(() => lent.fail(silentText), firstCopyMs);
    try {
      return (await lent.first) ?? (lent.isOver ? overText : undefined);
    } finally {
      clock.clearTimeout(late);
    }
  }

  /** Ends the line of a computer that was removed. */
  remove(computer: string): void {
    this.#lenders.get(computer)?.end();
    this.#limits.delete(computer);
    for (const lent of this.#lent.get(computer)?.values() ?? []) lent.fail(overText);
  }

  #accept({ socket, computer, line, rest }: Caller): void {
    this.#lenders.get(computer)?.end();
    const limits =
      this.#limits.get(computer) ??
      new ComputerLimits(this.#options.clock, { atOnce: burstBytes, perSecond: bytesPerSecond });
    this.#limits.set(computer, limits);
    const lender: Lender = new Lender(socket, {
      ...this.#options,
      computer,
      limits,
      isKnown: () => this.#options.computerOf(line) === computer,
      lent: () => this.#lent.get(computer) ?? new Map(),
      ended: () => {
        if (this.#lenders.get(computer) !== lender) return;
        this.#lenders.delete(computer);
        for (const lent of this.#lent.get(computer)?.values() ?? []) lent.gone();
      },
    });
    this.#lenders.set(computer, lender);
    lender.begin(rest);
  }
}

interface LenderOptions extends Pick<LoanDeskOptions, "clock" | "log"> {
  computer: string;
  limits: ComputerLimits;
  /** Whether the line in `authorized_keys` still is this computer's. */
  isKnown: () => boolean;
  lent: () => ReadonlyMap<string, LentSession>;
  ended: () => void;
}

/** One computer on the line, with its limits. */
class Lender {
  readonly #socket: Duplex;
  readonly #options: LenderOptions;
  readonly #reader = new LineReader(maxLoanLineBytes);
  #isEnded = false;
  #isGreeted = false;
  #told = "";
  #silent: unknown;
  #stalled: unknown;
  #resting: unknown;
  #knowing: unknown;

  constructor(socket: Duplex, options: LenderOptions) {
    this.#socket = socket;
    this.#options = options;
    socket.on("data", (chunk: Buffer) => this.receive(chunk));
    socket.on("drain", () => {
      options.clock.clearTimeout(this.#stalled);
      this.#stalled = undefined;
      this.sync();
    });
    endOnEof(socket, () => this.end());
    socket.once("close", () => this.end());
    this.#heard();
    this.#know();
  }

  /** Reads `rest` and what follows once the computer owes nothing for its lines before. */
  begin(rest: Buffer): void {
    const { limits, log, computer } = this.#options;
    this.#rest(limits.connect(), () => {
      limits.reads();
      const words = `The computer ${computer} connected to lend sessions`;
      if (limits.mayLog(words)) log(words);
      this.receive(rest);
    });
  }

  receive(chunk: Buffer): void {
    if (this.#isEnded || !chunk.length) return;
    const lines = this.#reader.push(chunk);
    if (!lines) return this.#refuse("a line over the limit");
    this.#heard();
    for (const line of lines) {
      if (!this.#take(line)) return this.#refuse("something else than what it lends");
      if (this.#isEnded) return;
    }
    this.#rest(this.#options.limits.share.take(chunk.length, lines.length));
  }

  /** Says which loans are wanted and who watches, once the computer read what was said before. */
  sync(): void {
    if (this.#isEnded || !this.#isGreeted || this.#socket.writableNeedDrain) return;
    const loans = [...this.#options.lent()].map(([loan, { watching }]) => ({ loan, watching }));
    const want: LoanWant = { do: "want", loans };
    const text = JSON.stringify(want);
    if (text === this.#told) return;
    this.#told = text;
    if (this.#socket.write(`${text}\n`)) return;
    this.#stalled = this.#options.clock.setTimeout(
      () => this.#refuse("nothing, and took no answer"),
      stalledMs,
    );
  }

  /** Ends the line once the computer was told that no loan is wanted any more. */
  leave(): void {
    if (this.#isEnded) return;
    this.sync();
    this.#socket.end();
    this.#finish();
    this.#options.clock.setTimeout(() => this.#socket.destroy(), 1000);
  }

  end(): void {
    if (this.#isEnded) return;
    this.#socket.destroy();
    this.#finish();
  }

  #finish(): void {
    const { clock, ended } = this.#options;
    this.#isEnded = true;
    clock.clearTimeout(this.#silent);
    clock.clearTimeout(this.#stalled);
    clock.clearTimeout(this.#resting);
    clock.clearTimeout(this.#knowing);
    ended();
  }

  #refuse(what: string): void {
    const { log, computer, limits } = this.#options;
    const words = `Ended the line of the computer ${computer} that lends sessions: it sent ${what}`;
    if (limits.mayLog(words)) log(words);
    this.end();
  }

  #heard(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#silent);
    this.#silent = clock.setTimeout(() => this.#refuse("nothing for too long"), silentMs);
  }

  /** The line in `authorized_keys` can be removed by hand, and nobody says so. */
  #know(): void {
    const { clock, isKnown } = this.#options;
    this.#knowing = clock.setTimeout(() => {
      if (!isKnown()) return this.end();
      this.#know();
    }, knownMs);
  }

  /** Leaves what the computer sends in its own memory for so long. */
  #rest(ms: number, then?: () => void): void {
    const { clock } = this.#options;
    if (!ms) return then?.();
    if (this.#resting !== undefined) return;
    this.#socket.pause();
    clock.clearTimeout(this.#silent);
    this.#resting = clock.setTimeout(() => {
      this.#resting = undefined;
      this.#heard();
      this.#socket.resume();
      then?.();
    }, ms);
  }

  #take(line: Buffer): boolean {
    if (!this.#isGreeted) {
      this.#isGreeted = line.toString("latin1") === '{"loans":1}';
      this.sync();
      return this.#isGreeted;
    }
    const message = readSent(line);
    if (!message) return false;
    if (message.is === "here" || message.is === "copy") {
      if (!this.#options.isKnown()) {
        this.end();
        return true;
      }
      if (message.is === "here") return true;
    }
    return this.#options.lent().get(message.loan)?.take(message) ?? true;
  }
}
