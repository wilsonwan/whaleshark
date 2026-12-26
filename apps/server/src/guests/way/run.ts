import type { SessionClock } from "../../timeline.ts";
import { Allowance, ofGuests, ofStrangers } from "../bounds.ts";
import { Violation, type Entrance } from "../door.ts";
import type { Started } from "../launch.ts";
import { BadFrame, dataFrame, Frames, messageFrame } from "../program/wire.ts";
import { WaySocket } from "./socket.ts";
import {
  maxWayAnswerBytes,
  unprovenTries,
  wayAnswerSchema,
  type WayAnswer,
  type WayOrder,
  type WhyNot,
} from "./wire.ts";

const startMs = 20_000;
const pingMs = 10_000;
const maxUnread = 16 * 1024 * 1024;
/** Bytes for visitors wait above this. So what visitors do never comes near to `maxUnread`. */
const fullAt = 1024 * 1024;
const own = 1;
/** As many as the door takes. Those above it wait only for their end. */
export const maxWayConnections = ofStrangers.most + ofGuests.most + own;
const answersASecond = 20;
const maxAnswersAtOnce = 100;

export type WayEnd = WhyNot | "unproven" | "start" | "ended" | "stopped" | "broken";
/** What the one who started the program hears of it, once it is proven. */
export type WayNews = Exclude<
  WayAnswer,
  { kind: "ready" | "proof" | "connection" | "close" | "sent" | "pong" | "cannot" }
>;

export interface WayRunOptions {
  clock: SessionClock;
  /** A folder that the program must not reach, with a file named `secret`. */
  outside: string;
  /** It is proven to be kept in, and waits for orders. */
  up: (about: Extract<WayAnswer, { kind: "ready" }>) => void;
  heard: (news: WayNews) => void;
  /** It ended without being asked to. `detail` is of the server's own words alone. */
  failed: (why: WayEnd, detail: string) => void;
}

/** One run of the program outside, which ends at the first thing it says that it must not. */
export class WayRun {
  readonly #options: WayRunOptions;
  readonly #answers: Allowance;
  readonly #sockets = new Map<number, WaySocket>();
  #started: Omit<Started, "lock"> | undefined;
  #phase: "starting" | "checking" | "proving" | "up" = "starting";
  #about: Extract<WayAnswer, { kind: "ready" }> | undefined;
  readonly #entrances = new Map<boolean, Entrance>();
  readonly #open = new Set<boolean>();
  readonly #hooks = new Set<number>();
  #last = 0;
  #ping = 0;
  #answeredPing = 0;
  #timer: unknown;
  #isOver = false;

  constructor(options: WayRunOptions) {
    this.#options = options;
    this.#answers = new Allowance(options.clock, answersASecond, maxAnswersAtOnce);
  }

  get isUp(): boolean {
    return this.#phase === "up" && !this.#isOver;
  }

  /** How many connections the program does not know to be over. */
  get connections(): number {
    return this.#sockets.size;
  }

  begin(started: Omit<Started, "lock">): void {
    this.#started = started;
    this.#timer = this.#options.clock.setTimeout(
      () => this.#fail("start", "it did not start in time"),
      startMs,
    );
    const frames = new Frames(
      {
        control: (message) => this.#take(message),
        data: (connection, bytes) => {
          if (connection > this.#last || !connection) throw new Violation("bytes of no connection");
          this.#sockets.get(connection)?.arrived(Buffer.from(bytes));
        },
      },
      maxWayAnswerBytes,
    );
    started.stdout.on("data", (chunk: Buffer) => {
      if (this.#isOver) return;
      try {
        frames.feed(chunk);
      } catch (error) {
        if (!(error instanceof BadFrame || error instanceof Violation)) throw error;
        this.#fail("broken", error.message);
      }
    });
    started.stdin.on("drain", () => {
      for (const socket of this.#sockets.values()) socket.goOn();
    });
    void started.ended.then(() => this.#fail("ended", "it stopped"));
  }

  send(order: WayOrder): void {
    this.#write(messageFrame(order));
  }

  /** Lets nobody in but the program's own visit, through this entrance. */
  prepare(entrance: Entrance, hooks = false): void {
    this.shut(hooks);
    this.#entrances.set(hooks, entrance);
  }

  /** Lets in whoever the entrance takes. */
  open(hooks = false): void {
    this.#open.add(hooks);
  }

  /** Ends every connection and lets nobody in. */
  shut(hooks = false): void {
    this.#open.delete(hooks);
    this.#entrances.get(hooks)?.end();
    this.#entrances.delete(hooks);
    for (const [id, socket] of this.#sockets) if (this.#hooks.has(id) === hooks) socket.destroy();
  }

  end(): void {
    if (this.#isOver) return;
    this.shut();
    this.shut(true);
    this.#isOver = true;
    this.#options.clock.clearTimeout(this.#timer);
    this.#started?.kill();
  }

  #fail(why: WayEnd, detail: string): void {
    if (this.#isOver) return;
    this.end();
    this.#options.failed(why, detail);
  }

  #write(bytes: Buffer): void {
    const stdin = this.#started?.stdin;
    if (this.#isOver || !stdin?.writable) return;
    if (stdin.writableLength > maxUnread) this.#fail("stopped", "it does not read");
    else stdin.write(bytes);
  }

  #take(message: unknown): void {
    if (this.#isOver) return;
    const { data: answer } = wayAnswerSchema.safeParse(message);
    if (!answer) throw new Violation("an unknown message");
    if (answer.kind === "cannot") return this.#fail(answer.why, "it said so");
    if (this.#phase !== "up") return this.#start(answer);
    if (answer.kind === "connection") return this.#arrived(answer);
    if (answer.kind === "close" || answer.kind === "sent") {
      if (answer.connection > this.#last) throw new Violation("a word on no connection");
      const socket = this.#sockets.get(answer.connection);
      if (answer.kind === "sent") socket?.sent(answer.bytes);
      else socket?.left();
      return;
    }
    if (!this.#answers.spend(1)) throw new Violation("too many messages");
    if (answer.kind === "pong") {
      if (answer.n !== this.#ping) throw new Violation("an answer to no question");
      this.#answeredPing = answer.n;
    } else if (answer.kind === "ready" || answer.kind === "proof")
      throw new Violation("a message out of turn");
    else this.#options.heard(answer);
  }

  #start(answer: WayAnswer): void {
    const { clock, outside } = this.#options;
    if (this.#phase === "starting" && answer.kind === "ready") {
      this.#phase = "checking";
      this.#about = answer;
      this.#started?.check(answer.pid).then(
        () => {
          if (this.#isOver) return;
          this.#phase = "proving";
          this.send({ kind: "prove", home: outside });
        },
        (error: unknown) => this.#fail("unproven", String(error)),
      );
    } else if (this.#phase === "proving" && answer.kind === "proof" && this.#about) {
      const open = unprovenTries(answer.proof);
      if (open.length) return this.#fail("unproven", open.join(", "));
      clock.clearTimeout(this.#timer);
      this.#phase = "up";
      this.#watch();
      this.#options.up(this.#about);
    } else throw new Violation("a message out of turn");
  }

  #arrived({
    connection,
    address,
    own,
    hooks: flag,
  }: Extract<WayAnswer, { kind: "connection" }>): void {
    const hooks = flag === true;
    if (connection <= this.#last) throw new Violation("a number that was given before");
    this.#last = connection;
    const socket = new WaySocket(connection, {
      isFull: () => (this.#started?.stdin.writableLength ?? 0) > fullAt,
      send: (order) => this.send(order),
      data: (id, bytes) => this.#write(dataFrame(id, bytes)),
      over: (id) => {
        this.#hooks.delete(id);
        this.#sockets.delete(id);
      },
    });
    socket.on("error", () => socket.destroy());
    this.#sockets.set(connection, socket);
    if (hooks) this.#hooks.add(connection);
    if (
      (!own && !this.#open.has(hooks)) ||
      !this.#entrances.get(hooks)?.arrived(socket, address, own)
    )
      socket.destroy();
    if (this.#sockets.size > maxWayConnections) this.#makePlace(socket);
  }

  /** The oldest goes that the door is done with, and the newest where there is none. */
  #makePlace(newest: WaySocket): void {
    for (const socket of this.#sockets.values())
      if (socket.writableEnded) return void socket.destroy();
    newest.destroy();
  }

  #watch(): void {
    this.#timer = this.#options.clock.setTimeout(() => {
      if (this.#answeredPing < this.#ping) return this.#fail("stopped", "it did not answer");
      this.send({ kind: "ping", n: ++this.#ping });
      this.#watch();
    }, pingMs);
  }
}
