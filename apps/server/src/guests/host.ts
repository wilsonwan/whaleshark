import { maxWebhookBodyBytes, maxWebhookHeaderBytes, webhookTimeoutMs } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { answerSchema } from "./answers.ts";
import { Allowance, ofOne } from "./bounds.ts";
import type { Audience } from "./addresses.ts";
import { Door, Violation, type Entrance } from "./door.ts";
import { LocalWay, localOrigin } from "./local-way.ts";
import { NotKeptIn, type Launcher, type Started } from "./launch.ts";
import {
  BadFrame,
  controlFrame,
  dataFrame,
  Frames,
  maxAnswerBytes,
  tries,
  type Answer,
  type Order,
  type Proof,
} from "./program/wire.ts";

const startMs = 10_000;
const pingMs = 10_000;
const stopMs = 1000;
/** How long the server waits before it starts a program again that ended, and how often. */
export const pauses = [1000, 5000, 30_000, 2 * 60_000, 10 * 60_000];
/** A program that ran this long starts over with the shortest pause. */
const steadyMs = 10 * 60_000;
const maxUnread = 8 * 1024 * 1024;
const answersASecond = 100;
const maxAnswersAtOnce = 400;

/** What a refused try says. Another word means that the try did not show anything. */
const refusals: ReadonlySet<string> = new Set([
  "ERR_ACCESS_DENIED",
  "EACCES",
  "EPERM",
  "EMFILE",
  "EAGAIN",
]);

export const unprovenText =
  "The page for guests could reach things on this computer that it must not, so it was not started.";
export const againText = "The page for guests stopped working. It starts again in a moment.";
export const givenUpText =
  "The page for guests stopped working too often, so it is not started again. Make a new link to try once more.";
export const uncheckedText =
  "This computer did not say in time how the page for guests is kept in, so it is not served yet. It is tried again in a moment.";
export const neverCheckedText =
  "This computer did not say how the page for guests is kept in, so it is not served. Make a new link to try once more.";
const notStoppedText = "it did not end a link";
const portText = "Another program uses the port of the guest links on this computer.";
const startText = "The page for guests could not be started on this computer.";

/** The tries that were not refused as they must be. */
export function unproven(proof: Proof, isLocked: boolean): string[] {
  return tries.filter((name) => (isLocked || name !== "own") && !refusals.has(proof[name]));
}

export type GuestAnswer = Extract<
  Answer,
  { kind: "opened" | "watching" | "suggestion" | "refused" }
>;

export interface Delivery {
  overflow?: { stream: AbortSignal; more: boolean };
  hook: string;
  body: Buffer;
  headers: Record<string, string>;
  at: number;
}
export interface HostOptions {
  receive?: (delivery: Delivery) => Promise<{ status: number }>;
  launcher: Launcher;
  clock: SessionClock;
  log: (line: string) => void;
  home: string;
  /** The port the links name, or 0 while there is none. */
  port: () => number;
  listening: (port: number) => void;
  /** The address of the page for people outside of this computer, or undefined. */
  outside?: () => string | undefined;
  /** The program is proven and serves. Now it can be told its links. */
  up: () => void;
  answered: (answer: GuestAnswer) => void;
  changed: () => void;
  /** Hears what each try gave, before the last limits and after them. */
  proved?: (proof: Proof, isLocked: boolean, pid: number) => void;
}

type Phase =
  | "starting"
  | "checking"
  | "first-proof"
  | "locking"
  | "last-proof"
  | "beginning"
  | "up";

/** Keeps the guest program running while it is wanted, and serves only with one that is proven. */
export class Host {
  readonly #options: HostOptions;
  readonly #door: Door;
  readonly #way: LocalWay;
  #wanted = false;
  #run: Run | undefined;
  #timer: unknown;
  #failures = 0;
  #problem: string | undefined;
  readonly #waiting = new Set<(problem: string | undefined) => void>();

  constructor(options: HostOptions) {
    this.#options = options;
    this.#door = new Door(
      options.clock,
      options.receive
        ? { ...ofOne, bytesIn: { ...ofOne.bytesIn, aSecond: maxWebhookBodyBytes } }
        : ofOne,
    );
    this.#way = new LocalWay(this.#door.entrance("here"));
  }

  /** Why guests cannot be served now, or undefined. */
  get problem(): string | undefined {
    return this.#problem;
  }

  get up(): boolean {
    return this.#run?.phase === "up";
  }

  get port(): number | undefined {
    return this.#way.port;
  }

  get connections(): number {
    return this.#door.connections;
  }

  /** A way in beside the one on this computer. */
  entrance(audience: Audience): Entrance {
    return this.#door.entrance(audience);
  }

  takeTurnedAway(): number {
    return this.#door.takeTurnedAway();
  }

  /** Call it when the address for people outside is another one, or there is none any more. */
  moved(): void {
    this.send({ kind: "allow", origins: this.#origins });
  }

  get #origins(): string[] {
    const outside = this.#options.outside?.();
    return [localOrigin(this.#way.port ?? 0), ...(outside === undefined ? [] : [outside])];
  }

  /** Starts the program where it does not run, also one that was given up. */
  want(): void {
    this.#wanted = true;
    if (this.#run) return;
    this.#options.clock.clearTimeout(this.#timer);
    this.#failures = 0;
    this.#problem = undefined;
    void this.#start();
  }

  /** Resolves once guests are served, or with why they are not. */
  ready(): Promise<string | undefined> {
    if (this.up) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.#waiting.add(resolve);
      this.want();
    });
  }

  end(): void {
    this.#wanted = false;
    this.#problem = undefined;
    this.#options.clock.clearTimeout(this.#timer);
    const run = this.#run;
    this.#run = undefined;
    run?.end();
    this.#door.detach();
    this.#way.close();
    this.#settle(startText);
  }

  /** Passes an order on. One that no program is there for is lost: the next is told everything. */
  send(order: Order): void {
    if (order.kind === "link") this.#door.linked(order.link.id);
    if (this.up) this.#run?.send(order);
  }

  /** Ends a link in the program, or the program with it when it does not say that it did. */
  stop(link: string): void {
    this.#door.unlinked(link);
    if (this.up) this.#run?.stop(link);
  }

  #settle(problem: string | undefined): void {
    for (const resolve of this.#waiting) resolve(problem);
    this.#waiting.clear();
  }

  async #start(): Promise<void> {
    const { launcher, clock, log } = this.#options;
    const missing = launcher.problem();
    if (missing) return this.#giveUp(missing);
    const run: Run = new Run({
      clock,
      door: this.#door,
      home: this.#options.home,
      up: () => {
        this.#problem = undefined;
        this.#options.up();
        this.#settle(undefined);
        this.#options.changed();
      },
      answered: this.#options.answered,
      receive: this.#options.receive,
      proved: this.#options.proved,
      origins: () => this.#origins,
      failed: (why, words, lasted) => {
        if (this.#run !== run) return;
        this.#run = undefined;
        this.#door.detach();
        log(`The guest program ended: ${why}${words ? ` (${JSON.stringify(words)})` : ""}`);
        if (why === unprovenText) this.#giveUp(why);
        else if (why === notStoppedText) void this.#start();
        else if (why === uncheckedText) this.#again(lasted, uncheckedText, neverCheckedText);
        else this.#again(lasted);
      },
    });
    this.#run = run;
    try {
      this.#options.listening(await this.#way.listen(this.#options.port()));
    } catch {
      if (this.#run !== run) return;
      this.#run = undefined;
      return this.#giveUp(portText);
    }
    if (this.#run !== run) {
      if (!this.#run) this.#way.close();
      return;
    }
    try {
      run.begin(launcher.start(), this.#way.port as number);
    } catch (error) {
      this.#run = undefined;
      log(`Could not start the guest program: ${String(error)}`);
      this.#giveUp(startText);
    }
  }

  #again(lasted: number, problem = againText, last = givenUpText): void {
    if (lasted >= steadyMs) this.#failures = 0;
    const pause = pauses[this.#failures++];
    if (pause === undefined) return this.#giveUp(last);
    this.#problem = problem;
    this.#timer = this.#options.clock.setTimeout(() => {
      if (this.#wanted) void this.#start();
    }, pause);
    this.#settle(problem === againText ? startText : problem);
    this.#options.changed();
  }

  #giveUp(problem: string): void {
    this.#door.detach();
    this.#way.close();
    this.#problem = problem;
    this.#settle(problem);
    this.#options.changed();
  }
}

interface RunOptions {
  clock: SessionClock;
  door: Door;
  home: string;
  up: () => void;
  answered: (answer: GuestAnswer) => void;
  receive: HostOptions["receive"];
  proved: HostOptions["proved"];
  origins: () => string[];
  /** `words` are of the start alone: what the program says after a guest reached it is unread. */
  failed: (why: string, words: string, lasted: number) => void;
}

class Run {
  readonly #options: RunOptions;
  readonly #answers: Allowance;
  readonly #stops = new Map<string, unknown>();
  phase: Phase = "starting";
  #started: Started | undefined;
  #pid = 0;
  #port = 0;
  #upAt = 0;
  #ping = 0;
  #answeredPing = 0;
  #timer: unknown;
  #over = false;

  constructor(options: RunOptions) {
    this.#options = options;
    this.#answers = new Allowance(options.clock, answersASecond, maxAnswersAtOnce);
  }

  begin(started: Started, port: number): void {
    this.#started = started;
    this.#port = port;
    const { clock } = this.#options;
    this.#timer = clock.setTimeout(() => this.#fail("it did not start in time"), startMs);
    const frames = new Frames(
      {
        control: (message) => this.#take(message),
        data: (connection, bytes) => {
          if (this.phase !== "up") throw new Violation("bytes before it may serve");
          this.#options.door.data(connection, bytes);
        },
      },
      this.#options.receive
        ? 4 * Math.ceil(maxWebhookBodyBytes / 3) + 6 * maxWebhookHeaderBytes + 1024
        : maxAnswerBytes,
    );
    started.stdout.on("data", (chunk: Buffer) => {
      if (this.#over) return;
      try {
        frames.feed(chunk);
      } catch (error) {
        if (!(error instanceof BadFrame || error instanceof Violation)) throw error;
        this.#fail(`it broke a rule: ${error.message}`);
      }
    });
    started.stdin.on("drain", () => {
      if (!this.#over && this.phase === "up") this.#options.door.drained();
    });
    void started.ended.then((words) => this.#fail("it stopped", this.phase === "up" ? "" : words));
  }

  send(order: Order): void {
    this.#write(controlFrame(order));
  }

  stop(link: string): void {
    if (this.#stops.has(link)) return;
    this.#stops.set(
      link,
      this.#options.clock.setTimeout(() => this.#fail(notStoppedText), stopMs),
    );
    this.send({ kind: "stop", link });
  }

  end(): void {
    if (this.#over) return;
    this.#over = true;
    const { clock } = this.#options;
    clock.clearTimeout(this.#timer);
    for (const timer of this.#stops.values()) clock.clearTimeout(timer);
    this.#started?.kill();
  }

  #fail(why: string, words = ""): void {
    if (this.#over) return;
    const lasted = this.phase === "up" ? this.#options.clock.now() - this.#upAt : 0;
    this.end();
    this.#options.failed(why, words, lasted);
  }

  #unread(error: unknown): void {
    this.#fail(error instanceof NotKeptIn ? unprovenText : uncheckedText, String(error));
  }

  #write(bytes: Buffer): boolean {
    const stdin = this.#started?.stdin;
    if (this.#over || !stdin?.writable) return false;
    if (stdin.writableLength > maxUnread) {
      this.#fail("it does not read");
      return false;
    }
    return stdin.write(bytes);
  }

  #take(message: unknown): void {
    if (this.#over) return;
    const { data: answer } = answerSchema.safeParse(message);
    if (!answer) throw new Violation("an unknown message");
    if (answer.kind === "close" && this.phase === "up") {
      this.#options.door.ended(answer.connection);
      return;
    }
    if (answer.kind === "guest" && this.phase === "up") {
      this.#options.door.guest(answer.connection, answer.link);
      return;
    }
    if (!this.#answers.spend(1)) throw new Violation("too many messages");
    if (this.phase === "up") this.#serve(answer);
    else this.#start(answer);
  }

  #start(answer: Answer): void {
    const { home, door, clock } = this.#options;
    const started = this.#started as Started;
    const prove = { kind: "prove", home, port: this.#port } as const;
    if (this.phase === "starting" && answer.kind === "ready") {
      this.phase = "checking";
      this.#pid = answer.pid;
      started.check(answer.pid).then(
        () => {
          if (this.#over) return;
          this.phase = "first-proof";
          this.send(prove);
        },
        (error: unknown) => this.#unread(error),
      );
    } else if (this.phase === "first-proof" && answer.kind === "proof") {
      this.#options.proved?.(answer.proof, false, this.#pid);
      const open = unproven(answer.proof, false);
      if (open.length) return this.#fail(unprovenText, `first: ${open.join(", ")}`);
      this.phase = "locking";
      started.lock(this.#pid).then(
        () => {
          if (this.#over) return;
          this.phase = "last-proof";
          this.send(prove);
        },
        (error: unknown) => this.#unread(error),
      );
    } else if (this.phase === "last-proof" && answer.kind === "proof") {
      this.#options.proved?.(answer.proof, true, this.#pid);
      const open = unproven(answer.proof, true);
      if (open.length) return this.#fail(unprovenText, `last: ${open.join(", ")}`);
      this.phase = "beginning";
      this.send({
        kind: "begin",
        origins: this.#options.origins(),
        ...(this.#options.receive && {
          hooks: {
            body: maxWebhookBodyBytes,
            headers: maxWebhookHeaderBytes,
            timeout: webhookTimeoutMs,
          },
        }),
      });
    } else if (this.phase === "beginning" && answer.kind === "up") {
      clock.clearTimeout(this.#timer);
      this.phase = "up";
      this.#upAt = clock.now();
      door.attach({
        send: (order) => this.send(order),
        data: (connection, bytes) => this.#write(dataFrame(connection, bytes)),
      });
      this.#options.up();
      this.#watch();
    } else throw new Violation("a message out of turn");
  }

  #watch(): void {
    this.#timer = this.#options.clock.setTimeout(() => {
      if (this.#answeredPing < this.#ping) return this.#fail("it did not answer");
      this.send({ kind: "ping", n: ++this.#ping });
      this.#watch();
    }, pingMs);
  }

  async #deliver(
    { connection, hook, headers, body, more }: Extract<Answer, { kind: "delivery" }>,
    receive: NonNullable<HostOptions["receive"]>,
    stream: AbortSignal | undefined,
  ): Promise<void> {
    let status = 503;
    try {
      const result = await receive({
        ...(stream && { overflow: { stream, more: !!more } }),
        hook,
        headers,
        body: Buffer.from(body, "base64"),
        at: this.#options.clock.now(),
      });
      if ([202, 401, 413, 429, 503].includes(result.status)) status = result.status;
    } catch {
      status = 503;
    }
    if (stream?.aborted) return;
    this.send({ kind: "result", connection, status });
    if (more) this.#options.door.checked(connection);
  }

  #serve(answer: Answer): void {
    switch (answer.kind) {
      case "delivery":
        if (!this.#options.receive) throw new Violation("a delivery to the guest page");
        void this.#deliver(
          answer,
          this.#options.receive,
          this.#options.door.delivery(answer.connection, answer.more),
        );
        return;
      case "opened":
      case "watching":
      case "suggestion":
      case "refused":
        this.#options.answered(answer);
        return;
      case "pong":
        if (answer.n !== this.#ping) throw new Violation("an answer to no question");
        this.#answeredPing = answer.n;
        return;
      case "stopped":
        if (!this.#stops.has(answer.link)) throw new Violation("the end of no link");
        this.#options.clock.clearTimeout(this.#stops.get(answer.link));
        this.#stops.delete(answer.link);
        return;
      default:
        throw new Violation("a message out of turn");
    }
  }
}
