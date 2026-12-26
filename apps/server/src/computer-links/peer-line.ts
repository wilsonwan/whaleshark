import { MoveStream, moveGreeting } from "./move-stream.ts";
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
import type { SessionClock } from "../timeline.ts";
import type { HubWay } from "./hub-way.ts";
import {
  hereMs,
  linkVersion,
  maxLinkLineBytes,
  modesVersion,
  readSaid,
  toolsVersion,
  written,
  type Asked,
  type Claim,
  type Said,
} from "./wire.ts";

const second = 1000;
const minute = 60 * second;
/** The pauses between tries at a computer that is not there, before chance changes them. */
export const pausesMs = [2, 10, 30, 60, 120].map((seconds) => seconds * second);
/** The pause after an answer that only a person can change. */
export const restMs = 10 * minute;
export const lookMs = 20 * second;
/** A line that lasted shorter than this counts as a failed try. */
const steadyMs = minute;
/** How long a sleep or a new network of this computer may still be what breaks a line. */
const movedMs = minute;
const openMs = 30 * second;
const goodbyeMs = 5 * second;
/** The word goes to a program that does not read it. */
const word = "link";

export type PeerState = "new" | "open" | NoLine;
const lasting: readonly PeerState[] = ["gone", "refused", "no-program", "old"];
/** What is worth a try through the hub. */
const elsewhere: readonly PeerState[] = [
  "unreachable",
  "blocked",
  "other-key",
  "tailscale-check",
  "tailscale-refused",
];

export interface PeerLineOptions {
  computer: string;
  clock: SessionClock;
  log: (line: string) => void;
  /** How to reach the computer directly, as far as it is known now. */
  way: Readonly<WayToHub>;
  hubWay: Pick<HubWay, "open">;
  network: () => string;
  changed: () => void;
  said: (message: Extract<Said, { is: "news" | "told" }>) => void;
  /** Its person ended the link there. */
  ended: () => void;
  start?: typeof startSsh | undefined;
  random?: (() => number) | undefined;
}

/** `lost` when the line broke, so that nobody knows whether the other computer did it. */
export type PeerAnswer = { text: string } | { error: string } | { lost: "away" | "broke" | "late" };
type OpenAttempt = (
  question: Parameters<typeof openLineToHub>[0],
  options: { signal: AbortSignal; connectSeconds?: number },
) => Promise<{ state: PeerState; wasOpen: boolean }>;
type Question = Pick<Extract<Asked, { do: "ask" }>, "tool" | "claim" | "input">;

/** The connection of this computer to one whose work its agents may ask for. */
export class PeerLine {
  readonly #options: PeerLineOptions;
  #state: PeerState = "new";
  /** Aborted when the line, or the try to open it, has to end. */
  #running: AbortController | undefined;
  #child: ChildProcessWithoutNullStreams | undefined;
  #failures = 0;
  #retry: unknown;
  #watch: unknown;
  #looked: { at: number; network: string };
  #movedAt = -Infinity;
  #saidHereAt = 0;
  readonly #calls = new Map<number, (answer: PeerAnswer) => void>();
  #lastCall = 0;
  #version = 0;
  #moves = false;
  #isStopped = false;

  get supportsMoves() {
    if (this.#state === "old") return false;
    return this.#state === "open" ? this.#moves : undefined;
  }

  async transfer(signal: AbortSignal, run: (stream: MoveStream) => Promise<void>) {
    let opened = false;
    await this.#route(
      signal,
      (question, options) =>
        new Promise((resolve, reject) => {
          const stop = new AbortController();
          const { clock, start } = this.#options;
          const late = clock.setTimeout(() => stop.abort(), openMs);
          openLineToHub(
            question,
            moveGreeting,
            {
              opened: (child, rest) => {
                clock.clearTimeout(late);
                opened = true;
                child.stdout.pause();
                const stream = new MoveStream(child.stdout, child.stdin, rest, signal);
                void run(stream)
                  .finally(() => {
                    stream.close();
                    stop.abort();
                  })
                  .then(() => resolve({ state: "open", wasOpen: true }), reject);
              },
              ended: (why) => {
                clock.clearTimeout(late);
                if (!opened) resolve({ state: why ?? "unreachable", wasOpen: false });
              },
            },
            { ...options, start, signal: AbortSignal.any([signal, stop.signal]) },
          );
        }),
      () => opened,
    );
    if (!opened) throw new Error("The computer could not be reached.");
  }

  constructor(options: PeerLineOptions) {
    this.#options = options;
    this.#looked = { at: options.clock.now(), network: options.network() };
    this.#look();
    this.#wait(0);
  }

  get state(): PeerState {
    return this.#state;
  }

  /** Whether the computer there is too old to run tools for this one. */
  get isOld(): boolean {
    return this.#state === "open" && this.#version < toolsVersion;
  }

  /** Whether this computer slept or changed its network so lately that the line may break from it. */
  get hasMoved(): boolean {
    return this.#movesNow() || this.#options.clock.now() - this.#movedAt <= movedMs;
  }

  ask(question: Question, limitMs: number, signal?: AbortSignal): Promise<PeerAnswer> {
    if (!this.#child || this.isOld) return Promise.resolve({ lost: "away" });
    const id = ++this.#lastCall;
    const { clock } = this.#options;
    return new Promise((resolve) => {
      const done = (answer: PeerAnswer) => {
        if (!this.#calls.delete(id)) return;
        clock.clearTimeout(late);
        signal?.removeEventListener("abort", cancel);
        resolve(answer);
      };
      const drop = () => {
        this.#send({ do: "cancel", id });
        done({ lost: "late" });
      };
      const cancel = () => drop();
      const late = clock.setTimeout(drop, limitMs);
      this.#calls.set(id, done);
      signal?.addEventListener("abort", cancel, { once: true });
      this.#send({ do: "ask", id, ...question });
      if (signal?.aborted) cancel();
    });
  }

  /** Lost when the line breaks. False when the computer there does not know the word. */
  tellModes(claims: Claim[]): boolean {
    if (this.#version < modesVersion) return false;
    this.#send({ do: "modes", claims });
    return true;
  }

  /** Tries again now, for example because there is another way to the hub. */
  startOver(): void {
    if (this.#isStopped || this.#child) return;
    this.#failures = 0;
    this.#cut();
    this.#wait(0);
  }

  /** Ends it. With a goodbye the other computer takes this one off its list. */
  stop({ saysGoodbye = false } = {}): void {
    if (this.#isStopped) return;
    this.#isStopped = true;
    const { clock } = this.#options;
    clock.clearTimeout(this.#retry);
    clock.clearTimeout(this.#watch);
    const leaving = this.#running;
    if (saysGoodbye && leaving && this.#child) {
      this.#send({ do: "end" });
      this.#child.stdin.end();
      this.#child = undefined;
      this.#running = undefined;
      this.#loseCalls();
      clock.setTimeout(() => leaving.abort(), goodbyeMs);
    } else this.#cut();
  }

  #send(message: Asked): void {
    this.#child?.stdin.write(written(message));
  }

  #cut(): void {
    this.#running?.abort();
    this.#running = undefined;
    this.#child = undefined;
    this.#loseCalls();
  }

  #loseCalls(): void {
    for (const lose of this.#calls.values()) lose({ lost: "broke" });
  }

  #say(state: PeerState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#options.log(`The line to the computer ${this.#options.computer}: ${state}`);
    this.#options.changed();
  }

  #wait(ms: number): void {
    const { clock, log, computer } = this.#options;
    clock.clearTimeout(this.#retry);
    this.#retry = clock.setTimeout(() => {
      const running = new AbortController();
      this.#running = running;
      this.#try(running.signal).catch((error: unknown) => {
        if (running.signal.aborted) return;
        log(`Could not open the line to the computer ${computer}: ${osReason(error)}`);
        this.#over(running.signal, "failed");
      });
    }, ms);
  }

  #over(signal: AbortSignal, state: PeerState, mayPass = false): void {
    if (signal.aborted || this.#isStopped) return;
    this.#cut();
    this.#failures++;
    this.#say(state);
    const rests = lasting.includes(state) && !mayPass;
    const pause = rests ? restMs : pausesMs[Math.min(this.#failures, pausesMs.length) - 1]!;
    const { random = Math.random } = this.#options;
    this.#wait(pause * (0.75 + random() / 2));
  }

  /** Whether this computer slept or changed its network since it last looked. */
  #movesNow(): boolean {
    const { clock, network } = this.#options;
    return clock.now() - this.#looked.at > 2 * lookMs || network() !== this.#looked.network;
  }

  /** Notices a new network and a computer that slept, and says now and then that this one is here. */
  #look(): void {
    const { clock, network } = this.#options;
    this.#watch = clock.setTimeout(() => {
      const now = clock.now();
      const moves = this.#movesNow();
      if (moves) this.#movedAt = now;
      this.#looked = { at: now, network: network() };
      this.#look();
      if (!this.#child) {
        if (moves) this.startOver();
      } else if (now - this.#saidHereAt >= hereMs - lookMs) {
        this.#saidHereAt = now;
        this.#send({ do: "here" });
      }
    }, lookMs);
  }

  async #try(signal: AbortSignal): Promise<void> {
    const { state, mayPass } = await this.#route(
      signal,
      this.#open.bind(this),
      () => !!this.#child,
    );
    this.#over(signal, state, mayPass);
  }

  async #route(signal: AbortSignal, open: OpenAttempt, opened: () => boolean) {
    const { way, computer, hubWay } = this.#options;
    let state: PeerState = "unreachable";
    let mayPass = false;
    if (way.addresses.length)
      ({ state, mayPass } = await atEachAddress(
        way,
        (address, connectSeconds) => open({ way, address, word }, { signal, connectSeconds }),
        signal,
      ));
    if (!signal.aborted && !this.#isStopped && !opened() && elsewhere.includes(state)) {
      const entrance = await hubWay.open(computer, signal);
      if (entrance) {
        try {
          const address = { address: "127.0.0.1", port: entrance.port };
          const through = { ...way, worked: undefined };
          ({ state } = await open({ way: through, address, word }, { signal }));
        } finally {
          entrance.close();
        }
      }
    }
    return { state, mayPass };
  }

  /** Resolves with why the line did not open, or after it was open with how it ended. */
  #open(
    question: Parameters<typeof openLineToHub>[0],
    { signal, connectSeconds }: { signal: AbortSignal; connectSeconds?: number },
  ): Promise<{ state: PeerState; wasOpen: boolean }> {
    const { clock, start } = this.#options;
    return new Promise((resolve) => {
      const attempt = new AbortController();
      let openedAt: number | undefined;
      const late = clock.setTimeout(() => done("unreachable"), openMs);
      const done = (state: PeerState) => {
        clock.clearTimeout(late);
        if (openedAt !== undefined && clock.now() - openedAt >= steadyMs) this.#failures = 0;
        resolve({ state, wasOpen: openedAt !== undefined });
        attempt.abort();
      };
      const take = (child: ChildProcessWithoutNullStreams, said: Said) => {
        if (said.is === "ended") {
          done("gone");
          if (!signal.aborted) this.#options.ended();
        } else if (said.is === "open" && openedAt === undefined) {
          clock.clearTimeout(late);
          openedAt = clock.now();
          this.#child = child;
          this.#version = said.link;
          this.#moves = !!said.moves;
          this.#say("open");
        } else if (said.is === "here" && said.moves) this.#moves = true;
        else if (said.is === "at") this.#options.way.told?.(said.addresses);
        else if (said.is === "answer") this.#calls.get(said.id)?.({ text: said.text });
        else if (said.is === "refusal") this.#calls.get(said.id)?.({ error: said.error });
        else if (said.is === "news" || said.is === "told") this.#options.said(said);
      };
      const opened = (child: ChildProcessWithoutNullStreams, rest: Buffer) => {
        const reader = new LineReader(maxLinkLineBytes);
        const receive = (chunk: Buffer) => {
          const lines = reader.push(chunk);
          if (!lines) return done("failed");
          for (const line of lines) {
            if (signal.aborted || attempt.signal.aborted) return;
            const said = readSaid(line);
            if (!said) return done("failed");
            take(child, said);
          }
        };
        child.stdout.on("data", receive);
        receive(rest);
      };
      openLineToHub(
        question,
        written({ link: linkVersion }),
        { opened, ended: (why) => done(why ?? (openedAt === undefined ? "gone" : "unreachable")) },
        {
          signal: AbortSignal.any([signal, attempt.signal]),
          start,
          ...(connectSeconds !== undefined && { connectSeconds }),
        },
      );
    });
  }
}
