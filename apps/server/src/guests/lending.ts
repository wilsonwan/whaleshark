import { randomBytes } from "node:crypto";
import {
  errorCode,
  maxGuestLoans,
  type GuestLoan,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { DatabaseSync } from "node:sqlite";
import { MethodError } from "../method-error.ts";
import { guestsChanged } from "../record/guests.ts";
import { pieces, type CopyChange } from "./copy.ts";
import { LoanLine, loanProblem, type LoanLineOptions } from "./loan-line.ts";
import { loanPieceBytes, type LoanWant } from "./loan-wire.ts";
import {
  copyOf,
  isOpen,
  linkNotice,
  newestOf,
  type CopyOptions,
  type GuestNotice,
  type OwnCopy,
} from "./own-copy.ts";
import type { CopyItem } from "./program/wire.ts";
import { SetBack } from "./set-back.ts";
import { lengths, LoanStore, longestWaitMs, type StoredLoan } from "./store.ts";

/** How long a loan waits for a link that uses it. */
export const unusedMs = 5 * 60_000;

const isHubText = "This computer is the hub. Share its sessions here instead of lending them.";
const noHubText =
  "This computer has not joined a hub, so its sessions cannot be shared with guests.";
const overText = "The session is not lent any more.";

export interface LendingOptions
  extends CopyOptions, Pick<LoanLineOptions, "way" | "log" | "start" | "random"> {
  db: DatabaseSync;
  sessions: CopyOptions["sessions"] & { check: (session: string) => void };
  /** The hub that is chosen, and whether it is this computer. */
  hub: () => { id: string | null; isHere: boolean };
  notify: (notice: GuestNotice) => void;
  changed: () => void;
  /** Hears of each session whose guests changed. */
  sharedChanged: (session: string) => void;
}

/** What the line that is open now still has to carry for a loan. */
interface Sending {
  isBegun: boolean;
  isCopied: boolean;
  hasTitle: boolean;
  items: Map<number, CopyItem>;
  first: number;
}

interface Lent {
  loan: StoredLoan;
  watching: number;
  own: OwnCopy | undefined;
  sending: Sending | undefined;
}

const newSending = (): Sending => ({
  isBegun: false,
  isCopied: false,
  hasTitle: true,
  items: new Map(),
  first: 1,
});

/**
 * What this computer lends to its hub. A person makes each loan here, and the hub can name a loan
 * and nothing else. Its time, its session and what a guest may see of that are decided here.
 */
export class Lending {
  readonly #options: LendingOptions;
  readonly #store: LoanStore;
  readonly #line: LoanLine;
  readonly #lent = new Map<string, Lent>();
  /** Loans that ended and that the hub may still have a link for, with when that ends as well. */
  readonly #over = new Map<string, number>();
  /** Those that the hub has to be told on the line that is open. */
  readonly #toTell = new Set<string>();
  readonly #setBack = new SetBack();
  #expiry: unknown;

  constructor(options: LendingOptions) {
    this.#options = options;
    this.#store = new LoanStore(options.db);
    this.#line = new LoanLine({
      clock: options.clock,
      log: options.log,
      way: options.way,
      start: options.start,
      random: options.random,
      wanted: (want) => this.#wanted(want),
      ready: () => this.#pump(),
      ended: () => this.#lineEnded(),
      slept: () => this.#endDue(),
      changed: options.changed,
    });
  }

  /** Call it once the directory holds every session. */
  start(): void {
    const { directory, clock } = this.#options;
    const { id, isHere } = this.#options.hub();
    for (const loan of this.#store.loans(isHere ? null : id)) this.#setBack.saw(loan.made);
    this.#followClock();
    for (const loan of this.#store.loans(isHere ? null : id)) {
      if (loan.until <= clock.now()) this.#store.remove(loan.id);
      else if (loan.over) this.#over.set(loan.id, loan.until);
      else {
        this.#lent.set(loan.id, { loan, watching: 0, own: undefined, sending: undefined });
        if (!isOpen(directory, loan.session)) this.#end(loan.id);
      }
    }
    this.#plan();
  }

  /** The loans go on after the next start. */
  stop(): void {
    this.#options.clock.clearTimeout(this.#expiry);
    this.#line.stop();
    for (const { own } of this.#lent.values()) own?.end();
    this.#lent.clear();
    this.#over.clear();
  }

  /** What was lent to the hub before is not lent to another one. */
  hubChanged(): void {
    for (const id of this.#lent.keys()) this.#end(id);
    this.#over.clear();
    this.#store.loans(null);
    this.#plan();
  }

  /** Call it when this computer joined its hub again, maybe at another address. */
  joined(): void {
    this.#line.startOver();
  }

  /** Undefined where nothing can be lent. */
  get state(): GuestLoan[] | undefined {
    const { hub, way } = this.#options;
    if (hub().isHere || !way()) return undefined;
    return [...this.#lent.values()].map((lent) => this.#shown(lent));
  }

  shared(session: string): { links: number; watching: number } {
    const of = [...this.#lent.values()].filter(({ loan }) => loan.used && loan.session === session);
    return { links: of.length, watching: of.reduce((sum, { watching }) => sum + watching, 0) };
  }

  renamed(session: string, title: string): void {
    for (const { loan, own, sending } of this.#lent.values())
      if (loan.session === session && own?.rename(title) && sending) sending.hasTitle = false;
    this.#pump();
  }

  endOf(session: string): void {
    for (const { loan } of this.#lent.values()) if (loan.session === session) this.#end(loan.id);
  }

  lend({
    session,
    name,
    scope,
    lasts,
    renews,
  }: ParsedParams<"guests.lend">): Result<"guests.lend"> {
    const { hub, way, sessions, directory, clock } = this.#options;
    const { id: chosen, isHere } = hub();
    if (isHere) throw new MethodError(errorCode.notAllowed, isHubText);
    if (chosen === null || !way()) throw new MethodError(errorCode.notAllowed, noHubText);
    sessions.check(session);
    if (!isOpen(directory, session)) throw new MethodError(errorCode.notFound, "No such session");
    const before = renews === undefined ? undefined : this.#lent.get(renews)?.loan;
    if (renews !== undefined && before?.session !== session)
      throw new MethodError(errorCode.notFound, overText);
    if (this.#lent.size >= maxGuestLoans)
      throw new MethodError(
        errorCode.limitReached,
        `This computer lends ${maxGuestLoans} times already. Stop one first.`,
      );
    this.#followClock();
    const now = clock.now();
    const from = before?.scope === "new" ? before.after : undefined;
    const loan: StoredLoan = {
      id: randomBytes(12).toString("base64url"),
      session,
      name,
      scope,
      after: scope === "all" ? 0 : (from ?? newestOf(sessions, session)),
      lasts,
      made: now,
      until: now + lengths[lasts],
      used: false,
      over: false,
    };
    this.#store.add(chosen, loan);
    const lent: Lent = { loan, watching: 0, own: undefined, sending: undefined };
    this.#lent.set(loan.id, lent);
    guestsChanged("lent");
    this.#plan(true);
    this.#options.changed();
    return { loan: this.#shown(lent) };
  }

  takeBack(id: string): void {
    if (!this.#lent.has(id)) throw new MethodError(errorCode.notFound, overText);
    this.#end(id);
  }

  #shown({ loan, watching }: Lent): GuestLoan {
    const problem = loanProblem(this.#line.state);
    return {
      id: loan.id,
      session: loan.session,
      name: loan.name,
      scope: loan.scope,
      lasts: loan.lasts,
      until: loan.until,
      used: loan.used,
      watching,
      ...(problem && { problem }),
    };
  }

  #end(id: string): void {
    const lent = this.#lent.get(id);
    if (!lent) return;
    const { loan } = lent;
    this.#lent.delete(id);
    lent.own?.end();
    if (loan.used) {
      this.#store.over(id);
      this.#over.set(id, loan.until);
      this.#options.sharedChanged(loan.session);
    } else this.#store.remove(id);
    if (this.#line.state === "open") this.#toTell.add(id);
    guestsChanged("returned");
    this.#pump();
    this.#plan();
    this.#options.changed();
  }

  /** The hub knows that this ended, or has nothing of it. */
  #forget(id: string): void {
    this.#over.delete(id);
    this.#store.remove(id);
  }

  /** Keeps the line while there is something to say, and ends what is over by the time alone. */
  #plan(soon = false): void {
    const { clock, hub } = this.#options;
    clock.clearTimeout(this.#expiry);
    const { isHere } = hub();
    this.#line.use(!isHere && this.#lent.size + this.#over.size > 0, { soon });
    const ends = [
      ...[...this.#lent.values()].map(({ loan }) => this.#dueOf(loan)),
      ...this.#over.values(),
    ];
    if (!ends.length) return;
    const left = Math.min(Math.max(Math.min(...ends) - clock.now(), 0), longestWaitMs);
    this.#expiry = clock.setTimeout(() => {
      this.#endDue();
      this.#plan();
    }, left);
  }

  /** Moves every end back when the clock was set back, so that nothing is lent for longer. */
  #followClock(): void {
    const ms = this.#setBack.by(this.#options.clock.now());
    if (!ms) return;
    this.#store.setBack(ms);
    for (const lent of this.#lent.values()) {
      const { made, until } = lent.loan;
      lent.loan = { ...lent.loan, made: made - ms, until: until - ms };
    }
    for (const [id, until] of this.#over) this.#over.set(id, until - ms);
    if (this.#lent.size) this.#options.changed();
  }

  #endDue(): void {
    this.#followClock();
    const now = this.#options.clock.now();
    for (const { loan } of this.#lent.values()) if (this.#dueOf(loan) <= now) this.#end(loan.id);
    for (const [id, until] of this.#over) if (until <= now) this.#forget(id);
  }

  #dueOf({ used, made, until }: StoredLoan): number {
    return used ? until : Math.min(until, made + unusedMs);
  }

  #lineEnded(): void {
    this.#toTell.clear();
    for (const lent of this.#lent.values()) {
      lent.sending = undefined;
      this.#watched(lent, 0);
    }
  }

  #watched(lent: Lent, count: number): void {
    if (lent.watching === count) return;
    lent.watching = count;
    this.#options.sharedChanged(lent.loan.session);
    this.#options.changed();
  }

  #wanted({ loans }: LoanWant): void {
    this.#endDue();
    const wanted = new Map(loans.map(({ loan, watching }) => [loan, watching]));
    for (const id of this.#toTell) if (!wanted.has(id)) this.#toTell.delete(id);
    for (const id of this.#over.keys()) if (!wanted.has(id)) this.#forget(id);
    for (const { loan } of this.#lent.values())
      if (loan.used && !wanted.has(loan.id)) {
        this.#end(loan.id);
        this.#forget(loan.id);
      }
    for (const [id, watching] of wanted) {
      const lent = this.#lent.get(id);
      if (!lent) this.#toTell.add(id);
      else {
        lent.sending ??= newSending();
        this.#watched(lent, watching);
      }
    }
    this.#pump();
    this.#plan();
  }

  /** Copies the session, which nobody did before the hub asked for the loan. */
  #open(lent: Lent): OwnCopy | undefined {
    lent.own ??= copyOf(
      this.#options,
      lent.loan,
      (change) => {
        if (lent.sending?.isBegun) this.#queue(lent.sending, change);
        this.#pump();
      },
      () => {
        if (lent.sending?.isBegun) this.#line.restart();
      },
    );
    return lent.own;
  }

  #queue(sending: Sending, { items, first }: CopyChange): void {
    for (const item of items) sending.items.set(item.n, item);
    sending.first = first;
    for (const n of sending.items.keys()) if (n < first) sending.items.delete(n);
  }

  /** Sends what waits for as long as the line takes it. Of an item only the last version waits. */
  #pump(): void {
    while (this.#line.canTake) {
      this.#endDue();
      const [ended] = this.#toTell;
      if (ended !== undefined) {
        this.#toTell.delete(ended);
        this.#line.send({ is: "over", loan: ended });
        continue;
      }
      const next = [...this.#lent.values()].find(({ sending }) => sending && !isDone(sending));
      if (!next) return;
      this.#sendOf(next, next.sending!);
    }
  }

  #sendOf(lent: Lent, sending: Sending): void {
    const { loan } = lent;
    if (!sending.isBegun) return this.#begin(lent, sending);
    if (!sending.hasTitle) {
      sending.hasTitle = true;
      this.#line.send({ is: "title", loan: loan.id, title: lent.own?.title ?? "" });
      return;
    }
    if (!sending.items.size) {
      sending.isCopied = true;
      this.#line.send({ is: "copied", loan: loan.id });
      return;
    }
    const change = { items: [...sending.items.values()], first: sending.first };
    const piece = pieces(change, loanPieceBytes).next().value!;
    for (const { n } of piece.items) sending.items.delete(n);
    this.#line.send({
      is: "items",
      loan: loan.id,
      items: piece.items.map(({ rev: _rev, ...item }) => item),
      first: piece.first,
    });
  }

  #begin(lent: Lent, sending: Sending): void {
    const { loan } = lent;
    const own = this.#open(lent);
    if (!own) return this.#end(loan.id);
    sending.isBegun = true;
    this.#queue(sending, own.copy.all);
    if (!loan.used) {
      this.#store.use(loan.id);
      lent.loan = { ...loan, used: true };
      this.#options.notify(linkNotice(loan.id, loan, own.title));
      this.#options.sharedChanged(loan.session);
      this.#options.changed();
      this.#plan();
    }
    this.#line.send({
      is: "copy",
      loan: loan.id,
      session: loan.session,
      scope: loan.scope,
      lasts: loan.lasts,
      left: Math.max(0, loan.until - this.#options.clock.now()),
      name: own.copy.name,
      title: own.title,
    });
  }
}

const isDone = ({ isBegun, isCopied, hasTitle, items }: Sending): boolean =>
  isBegun && isCopied && hasTitle && !items.size;
