import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { osReason } from "../exit.ts";
import {
  atEachAddress,
  openLineToHub,
  type NoLine,
  type startSsh,
  type WayToHub,
} from "../hub/courier.ts";
import { LineReader } from "../hub/mcp-requests.ts";
import { linkProblem } from "../hub/problems.ts";
import { hubGuestsWord } from "../hub/program.ts";
import { hubChanged } from "../record/hub.ts";
import type { SessionClock } from "../timeline.ts";
import {
  hereMs,
  loansGreeting,
  maxLoanLineBytes,
  readWant,
  stalledMs,
  type LoanSent,
  type LoanWant,
} from "./loan-wire.ts";
import { Share } from "./share.ts";

const second = 1000;
const minute = 60 * second;
/** The pauses between tries at a hub that is not there, before chance changes them. */
export const pausesMs = [2, 5, 15, 30, 48].map((seconds) => seconds * second);
/** The pause after an answer that only a person can change. */
export const restMs = 30 * minute;
/** A line that lasted shorter than this counts as a failed try. */
const steadyMs = minute;
const openMs = 30 * second;
const goodbyeMs = 5 * second;

export type LoanLineState = "off" | "new" | "open" | NoLine;
const lasting: readonly LoanLineState[] = [
  "gone",
  "refused",
  "other-key",
  "tailscale-check",
  "tailscale-refused",
  "no-program",
  "old",
];

export interface LoanLineOptions {
  clock: SessionClock;
  log: (line: string) => void;
  /** How to reach the hub, once this computer joined. */
  way: () => WayToHub | undefined;
  /** The hub said which loans it wants on the line that is open. */
  wanted: (want: LoanWant) => void;
  /** The line can take more, or it ended. */
  ready: () => void;
  ended: () => void;
  /** This computer slept for a while. */
  slept: () => void;
  changed: () => void;
  start?: typeof startSsh;
  random?: () => number;
}

export function loanProblem(state: LoanLineState): string | undefined {
  switch (state) {
    case "off":
    case "new":
    case "open":
      return undefined;
    case "old":
      return "Update Whaleshark on the hub to share sessions of this computer with guests.";
    case "gone":
    case "refused":
      return "This computer may not use the hub any more.";
    case "failed":
      return "The hub gave no proper answer. Update Whaleshark on both computers.";
    case "unreachable":
      return "This computer cannot reach the hub now. It tries again by itself.";
    default:
      return linkProblem(state, []).message;
  }
}

/** The line over which this computer gives its hub the copies of what it lends. */
export class LoanLine {
  readonly #options: LoanLineOptions;
  #isOn = false;
  #state: LoanLineState = "off";
  /** Aborted when the line, or the try to open it, has to end. */
  #running: AbortController | undefined;
  #child: ChildProcessWithoutNullStreams | undefined;
  #failures = 0;
  #retry: unknown;
  #beat: unknown;
  #stalled: unknown;
  #beatAt = 0;

  constructor(options: LoanLineOptions) {
    this.#options = options;
  }

  get state(): LoanLineState {
    return this.#state;
  }

  /** Whether more can be sent now without waiting in this computer's memory. */
  get canTake(): boolean {
    return this.#child !== undefined && !this.#child.stdin.writableNeedDrain;
  }

  /** Begins, or ends once what was sent is out. `soon` tries again now instead of after a pause. */
  use(isOn: boolean, { soon = false } = {}): void {
    if (isOn && this.#isOn) {
      if (soon && !this.#running) this.#wait(0, 0);
      return;
    }
    if (!isOn && !this.#isOn) return;
    this.#isOn = isOn;
    this.#failures = 0;
    if (isOn) {
      this.#say("new");
      this.#beatAt = this.#options.clock.now();
      this.#look();
      return this.#wait(0, 0);
    }
    this.#rest();
    this.#sayGoodbye();
    this.#cut();
    this.#say("off");
  }

  /** Begins again, for example because there is another way to the hub. */
  startOver(): void {
    if (this.#state !== "open") this.#restart();
  }

  #restart(): void {
    if (!this.#isOn) return;
    this.#cut();
    this.#say("new");
    this.#wait(0, 0);
  }

  stop(): void {
    this.#isOn = false;
    this.#rest();
    this.#cut();
  }

  send(message: LoanSent): void {
    const { clock } = this.#options;
    const child = this.#child;
    if (!child) return;
    if (child.stdin.write(`${JSON.stringify(message)}\n`) || this.#stalled !== undefined) return;
    this.#stalled = clock.setTimeout(() => {
      this.#options.log("Ended the line of the loans: the hub took nothing");
      this.#cut();
      this.#over("unreachable");
    }, stalledMs);
  }

  /** Lets the hub read what was sent already. */
  #sayGoodbye(): void {
    const { clock } = this.#options;
    const leaving = this.#running;
    if (!this.#child || !leaving) return;
    this.#running = undefined;
    this.#child.stdin.end();
    clock.setTimeout(() => leaving.abort(), goodbyeMs);
  }

  #rest(): void {
    this.#options.clock.clearTimeout(this.#retry);
    this.#options.clock.clearTimeout(this.#beat);
  }

  #cut(): void {
    const { clock, ended } = this.#options;
    this.#running?.abort();
    this.#running = undefined;
    clock.clearTimeout(this.#stalled);
    this.#stalled = undefined;
    if (!this.#child) return;
    this.#child = undefined;
    ended();
  }

  #say(state: LoanLineState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#options.log(`Lending sessions to the hub: ${state}`);
    hubChanged("guests", state);
    this.#options.changed();
  }

  #wait(ms: number, failures = this.#failures): void {
    const { clock, log } = this.#options;
    this.#failures = failures;
    clock.clearTimeout(this.#retry);
    this.#retry = clock.setTimeout(() => {
      const running = new AbortController();
      this.#running = running;
      this.#try(running.signal).catch((error: unknown) => {
        if (this.#running !== running) return;
        log(`Could not open the line of the loans: ${osReason(error)}`);
        this.#cut();
        this.#over("failed");
      });
    }, ms);
  }

  #over(state: LoanLineState, mayPass = false): void {
    if (!this.#isOn) return;
    this.#failures++;
    this.#say(state);
    const rests = lasting.includes(state) && !mayPass;
    const pause = rests ? restMs : pausesMs[Math.min(this.#failures, pausesMs.length) - 1]!;
    const { random = Math.random } = this.#options;
    this.#wait(pause * (0.75 + random() / 2));
  }

  /** Says that this computer is there, and notices when it slept, as its line may be dead then. */
  #look(): void {
    const { clock } = this.#options;
    this.#beat = clock.setTimeout(() => {
      const hasSlept = clock.now() - this.#beatAt > 2 * hereMs;
      this.#beatAt = clock.now();
      this.#look();
      if (hasSlept) {
        this.#options.slept();
        this.#restart();
      } else if (this.canTake) this.send({ is: "here" });
    }, hereMs);
  }

  async #try(signal: AbortSignal): Promise<void> {
    const way = this.#options.way();
    if (!way) return;
    const { state, mayPass } = await atEachAddress(
      way,
      async (address, connectSeconds) => {
        const question = { way, address, word: hubGuestsWord };
        const { state, wasOpen } = await this.#open(question, { signal, connectSeconds });
        return { state, wasOpen: wasOpen || this.#running?.signal !== signal };
      },
      signal,
    );
    if (this.#running?.signal !== signal) return;
    this.#cut();
    this.#over(state, mayPass);
  }

  /** Resolves with why the line did not open, or after it was open with how it ended. */
  #open(
    question: Parameters<typeof openLineToHub>[0],
    { signal, connectSeconds }: { signal: AbortSignal; connectSeconds: number },
  ): Promise<{ state: NoLine; wasOpen: boolean }> {
    const { clock, log, start, wanted, ready } = this.#options;
    return new Promise((resolve) => {
      const attempt = new AbortController();
      const both = AbortSignal.any([signal, attempt.signal]);
      let openedAt: number | undefined;
      const late = clock.setTimeout(() => done("unreachable"), openMs);
      const done = (state: NoLine) => {
        clock.clearTimeout(late);
        if (openedAt !== undefined && clock.now() - openedAt >= steadyMs) this.#failures = 0;
        resolve({ state, wasOpen: openedAt !== undefined });
        attempt.abort();
      };
      const reader = new LineReader(maxLoanLineBytes);
      const share = new Share(clock, { atOnce: 256 * 1024, perSecond: 32 * 1024 });
      const receive = (child: ChildProcessWithoutNullStreams, chunk: Buffer) => {
        if (this.#child !== child) return;
        const lines = reader.push(chunk);
        if (!lines) return refuse();
        for (const line of lines) {
          const want = readWant(line);
          if (!want) return refuse();
          wanted(want);
          if (this.#child !== child) return;
        }
        const rest = share.take(chunk.length, lines.length);
        if (!rest) return;
        child.stdout.pause();
        clock.setTimeout(() => child.stdout.resume(), rest);
      };
      const refuse = () => {
        log("Ended the line of the loans: the hub sent something else than what it wants");
        done("failed");
      };
      const opened = (child: ChildProcessWithoutNullStreams, rest: Buffer) => {
        clock.clearTimeout(late);
        openedAt = clock.now();
        this.#child = child;
        child.stdin.on("drain", () => {
          if (this.#child !== child) return;
          clock.clearTimeout(this.#stalled);
          this.#stalled = undefined;
          ready();
        });
        this.#say("open");
        child.stdout.on("data", (chunk: Buffer) => receive(child, chunk));
        receive(child, rest);
      };
      openLineToHub(
        question,
        loansGreeting,
        { opened, ended: (why) => done(why ?? "unreachable") },
        { signal: both, start, connectSeconds },
      );
    });
  }
}
