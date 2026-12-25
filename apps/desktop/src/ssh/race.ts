import type { AttemptKind, Carrier, CarrierEvents } from "../server-connection";
import type { ConnectFailure } from "../server-state";
import type { Ways } from "./transport";
import type { LearnedWay, PlacedWay } from "../../../../packages/ways/src/ways";

/** How long the way that worked last has to itself. */
export const aheadMs = 500;

/** One `ssh` of an attempt, or a race of several. */
export interface AttemptRun extends Carrier {
  readonly live: boolean;
  /** Resolves once connected. */
  readonly ready: Promise<void>;
  /** Resolves once nothing that it started runs any more. */
  readonly exited: Promise<void>;
  /** The computer let this device in and answered, also when no server runs there. */
  readonly hasAnswered: boolean;
  /** Whether the server answered over the sign-in that is kept. */
  readonly usedKept: boolean;
}

export interface RunOptions {
  kind: AttemptKind;
  previous: Promise<void>;
  way?: PlacedWay;
  /** For the way of the connection itself: resolves once no learned way can win any more. */
  others?: () => Promise<void>;
}

export interface RaceOptions {
  ways: Ways;
  kind: AttemptKind;
  previous: Promise<void>;
  events: CarrierEvents;
  run: (events: CarrierEvents, options: RunOptions) => AttemptRun;
  refuse: (way: PlacedWay) => void;
}

interface Leg {
  way?: PlacedWay;
  run?: AttemptRun;
}

const canAsk = ({ outcome }: ConnectFailure) =>
  outcome?.state === "needs-person" &&
  (outcome.reason === "auth" || outcome.reason === "host-key-unknown");

/**
 * Tries every way to a computer, the one that worked last a little before the others, and keeps the
 * first that lets this device in. Nobody is asked anything until no way did. Then the way of the
 * connection itself decides what to say, and a person may answer its questions.
 */
export class Race implements AttemptRun {
  readonly hasOthers = true;
  readonly #options: RaceOptions;
  readonly #legs: Leg[] = [];
  readonly #running = new Set<Leg>();
  readonly #timer: ReturnType<typeof setTimeout>;
  #waiting: (PlacedWay | undefined)[];
  #winner: Leg | undefined;
  #typed: Leg | undefined;
  #typedFailure: ConnectFailure | undefined;
  #isAsking = false;
  #isOver = false;
  #resolveReady!: () => void;
  readonly ready = new Promise<void>((resolve) => (this.#resolveReady = resolve));
  #resolveOver!: () => void;
  readonly #over = new Promise<void>((resolve) => (this.#resolveOver = resolve));
  #resolveOthers!: () => void;
  readonly #others = new Promise<void>((resolve) => (this.#resolveOthers = resolve));
  readonly exited: Promise<void> = this.#over
    .then(() => Promise.all(this.#legs.flatMap(({ run }) => run?.exited ?? [])))
    .then(() => {});

  constructor(options: RaceOptions) {
    this.#options = options;
    const [first, ...rest] = options.ways.order;
    this.#waiting = rest;
    this.#timer = setTimeout(() => this.#startRest(), aheadMs);
    this.#start(first);
  }

  get live(): boolean {
    return this.#winner?.run?.live ?? false;
  }

  get hasAnswered(): boolean {
    return this.#legs.some(({ run }) => run?.hasAnswered);
  }

  get usedKept(): boolean {
    return this.#legs.some(({ run }) => run?.usedKept);
  }

  get isThroughHub(): boolean {
    return (this.#winner ?? this.#typed)?.run?.isThroughHub ?? false;
  }

  get way(): LearnedWay | undefined {
    return this.#winner?.way;
  }

  get server(): string | undefined {
    return this.#winner?.way && this.#options.ways.server;
  }

  refuse(): void {
    if (this.#winner?.way) this.#options.refuse(this.#winner.way);
  }

  unsentBytes(): number {
    return this.#winner?.run?.unsentBytes() ?? 0;
  }

  write(bytes: Uint8Array): void {
    this.#winner?.run?.write(bytes);
  }

  close(): void {
    this.#end();
    this.#winner?.run?.close();
  }

  #start(way: PlacedWay | undefined, kind: AttemptKind = "background"): void {
    const leg: Leg = { way };
    const { events, previous } = this.#options;
    const wins = () => this.#winner === leg;
    this.#legs.push(leg);
    this.#running.add(leg);
    leg.run = this.#options.run(
      {
        connected: () => this.#win(leg),
        failed: (failure) => this.#lose(leg, failure),
        data: (bytes) => wins() && events.data(bytes),
        closed: () => wins() && events.closed(),
        drained: () => wins() && events.drained?.(),
        exited: () => wins() && events.exited?.(),
      },
      {
        kind,
        previous: this.#typed && !way ? this.#typed.run!.exited : previous,
        ...(way && { way }),
        ...(!way && kind === "background" && { others: () => this.#endOthers() }),
      },
    );
    if (!way) this.#typed = leg;
  }

  #startRest(): void {
    clearTimeout(this.#timer);
    for (const way of this.#waiting.splice(0)) if (!this.#isOver) this.#start(way);
    if (![...this.#running].some(({ way }) => way)) this.#resolveOthers();
  }

  #endOthers(): Promise<void> {
    this.#startRest();
    return this.#others;
  }

  #win(leg: Leg): void {
    if (this.#isOver) return;
    this.#winner = leg;
    this.#end();
    this.#resolveReady();
    this.#options.events.connected();
  }

  #lose(leg: Leg, failure: ConnectFailure): void {
    if (this.#isOver) return;
    this.#running.delete(leg);
    if (!leg.way) this.#typedFailure = failure;
    if (leg.run?.hasAnswered || this.#isAsking) return this.#fail(failure);
    this.#startRest();
    if (this.#running.size) return;
    const last = this.#typedFailure!;
    if (this.#options.kind !== "person" || !canAsk(last)) return this.#fail(last);
    this.#isAsking = true;
    this.#start(undefined, "person");
  }

  #fail(failure: ConnectFailure): void {
    this.#end();
    this.#options.events.failed(failure);
  }

  /** Ends every `ssh` but the one that won. */
  #end(): void {
    clearTimeout(this.#timer);
    this.#isOver = true;
    this.#waiting = [];
    for (const leg of this.#running) if (leg !== this.#winner) leg.run?.close();
    this.#running.clear();
    this.#resolveOthers();
    this.#resolveOver();
  }
}
