import type { ForwardRequest, HubState } from "@whaleshark/protocol";
import { osReason } from "../exit.ts";
import { connectStream, type ForwardSocketFactory, type Refusal } from "../forward-socket.ts";
import type { Endpoint } from "../phones/ssh.ts";
import { hubChanged } from "../record/hub.ts";
import type { SessionClock } from "../timeline.ts";
import {
  atEachAddress,
  openLineToHub,
  type NoLine,
  type startSsh,
  type WayToHub,
} from "./courier.ts";
import { reachProblem } from "./problems.ts";
import { hubReachWord } from "./program.ts";
import { answerMs, askMs, ReachPipe, reachVersion } from "./reach-pipe.ts";

const second = 1000;
const minute = 60 * second;
/** The pauses between tries at a hub that is not there, before chance changes them. */
export const pausesMs = [5, 15, 60, 3 * 60, 5 * 60].map((seconds) => seconds * second);
/** The pause after an answer that only a person can change. */
export const restMs = 30 * minute;
export const lookMs = 20 * second;
/** A line that lasted shorter than this counts as a failed try, so that two cannot chase each other. */
export const steadyMs = minute;
export const maxOpenings = 20;
const openingsMs = minute;
const openMs = 30 * second;
const connectMs = 10 * second;
const readSize = 16 * 1024;

export type ReachState = "off" | "new" | "open" | "no-ssh" | "off-at-hub" | NoLine;
const lasting: readonly ReachState[] = [
  "no-ssh",
  "gone",
  "refused",
  "other-key",
  "tailscale-check",
  "tailscale-refused",
  "no-program",
  "old",
];

export interface ReachHereOptions {
  clock: SessionClock;
  log: (line: string) => void;
  /** How to reach the hub, once this computer joined. */
  way: () => WayToHub | undefined;
  /** This computer's own SSH server, at the port at which devices know it. */
  sshServer: (signal: AbortSignal) => Promise<Endpoint | "blocked" | undefined>;
  /** Differs after the computer's own addresses changed. */
  network: () => string;
  changed: () => void;
  start?: typeof startSsh;
  socket?: ForwardSocketFactory;
  random?: () => number;
}

/** The line of this computer to its hub, over which devices reach its SSH server and nothing else. */
export class ReachHere {
  readonly #options: ReachHereOptions;
  #isOn = false;
  #state: ReachState = "off";
  /** Aborted when the line, or the try to open it, has to end. */
  #running: AbortController | undefined;
  #pipe: ReachPipe | undefined;
  #server: Endpoint | undefined;
  #failures = 0;
  #retry: unknown;
  #watch: unknown;
  #looked = { at: 0, network: "" };
  /** Set while the hub has to answer. */
  #answer: unknown;
  #openings: number[] = [];

  constructor(options: ReachHereOptions) {
    this.#options = options;
  }

  get state(): NonNullable<HubState["reachHere"]> {
    return { on: this.#isOn, state: this.#state, ...reachProblem(this.#state) };
  }

  /** Begins or ends at once. A line that is open stays. */
  use(isOn: boolean): void {
    if (isOn && this.#pipe) return;
    this.#stop();
    this.#isOn = isOn;
    this.#failures = 0;
    this.#say(isOn ? "new" : "off");
    if (!isOn) return;
    this.#looked = { at: this.#options.clock.now(), network: this.#options.network() };
    this.#look();
    this.#wait(0);
  }

  /** Begins again, for example because there is another way to the hub. */
  startOver(): void {
    if (!this.#isOn) return;
    this.use(true);
  }

  /** Call it when the computer's SSH server may be another one, or gone. */
  serverChanged(): void {
    if (this.#pipe) this.#findAgain(this.#running!.signal);
    else if (this.#isOn) this.#soon();
  }

  stop(): void {
    this.#stop();
    this.#isOn = false;
  }

  #stop(): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#retry);
    clock.clearTimeout(this.#watch);
    this.#cut();
  }

  #cut(): void {
    this.#running?.abort();
    this.#running = undefined;
    this.#pipe?.end();
    this.#pipe = undefined;
    this.#options.clock.clearTimeout(this.#answer);
    this.#answer = undefined;
  }

  #say(state: ReachState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#options.log(`Being reached through the hub: ${state}`);
    hubChanged("reach", state);
    this.#options.changed();
  }

  #wait(ms: number): void {
    const { clock, log } = this.#options;
    clock.clearTimeout(this.#retry);
    this.#retry = clock.setTimeout(() => {
      const running = new AbortController();
      this.#running = running;
      this.#try(running.signal).catch((error: unknown) => {
        if (running.signal.aborted) return;
        log(`Could not open the line to the hub: ${osReason(error)}`);
        this.#over(running.signal, "failed");
      });
    }, ms);
  }

  /** Ends the line or the try that `signal` belongs to, and tries again after a pause. */
  #over(signal: AbortSignal, state: ReachState, mayPass = false): void {
    if (signal.aborted) return;
    this.#cut();
    this.#failures++;
    this.#say(state);
    const rests = lasting.includes(state) && !mayPass;
    const pause = rests ? restMs : pausesMs[Math.min(this.#failures, pausesMs.length) - 1]!;
    const { random = Math.random } = this.#options;
    this.#wait(pause * (0.75 + random() / 2));
  }

  #soon(): void {
    if (this.#running) return;
    this.#failures = 0;
    this.#wait(second);
  }

  /** Notices a new network and a computer that slept, and asks a quiet hub whether it is there. */
  #look(): void {
    const { clock, network } = this.#options;
    this.#watch = clock.setTimeout(() => {
      const before = this.#looked;
      this.#looked = { at: clock.now(), network: network() };
      const hasSlept = clock.now() - before.at > 2 * lookMs;
      const isElsewhere = this.#looked.network !== before.network;
      this.#look();
      if (this.#pipe) this.#ask(this.#pipe, hasSlept || isElsewhere);
      else if (hasSlept || isElsewhere) this.#soon();
    }, lookMs);
  }

  #ask(pipe: ReachPipe, isDoubtful: boolean): void {
    const { clock } = this.#options;
    const now = clock.now();
    if (this.#answer !== undefined || (!isDoubtful && now - pipe.heardAt < askMs - lookMs)) return;
    const { signal } = this.#running!;
    pipe.send({ type: "there" });
    this.#answer = clock.setTimeout(() => {
      this.#answer = undefined;
      if (pipe.heardAt < now) this.#over(signal, "unreachable");
    }, answerMs);
  }

  async #find(signal: AbortSignal): Promise<Endpoint | "blocked" | undefined> {
    const server = await this.#options.sshServer(signal);
    if (!signal.aborted) this.#server = typeof server === "object" ? server : undefined;
    return server;
  }

  /** Ends the line when there is no SSH server any more. */
  #findAgain(signal: AbortSignal): void {
    this.#find(signal).then(
      (server) => {
        if (!server) this.#over(signal, "no-ssh");
      },
      (error: unknown) => {
        if (!signal.aborted)
          this.#options.log(`Could not look for the SSH server: ${osReason(error)}`);
      },
    );
  }

  async #try(signal: AbortSignal): Promise<void> {
    const way = this.#options.way();
    if (!way) return;
    const server = await this.#find(signal);
    if (signal.aborted) return;
    if (!server) return this.#over(signal, "no-ssh");
    const { state, mayPass } = await atEachAddress(
      way,
      (address, connectSeconds) =>
        this.#open({ way, address, word: hubReachWord }, { signal, connectSeconds }),
      signal,
    );
    this.#over(signal, state, mayPass);
  }

  /** Resolves with why the line did not open, or after it was open with how it ended. */
  #open(
    question: Parameters<typeof openLineToHub>[0],
    { signal, connectSeconds }: { signal: AbortSignal; connectSeconds: number },
  ): Promise<{ state: ReachState; wasOpen: boolean }> {
    const { clock, log, start } = this.#options;
    return new Promise((resolve) => {
      const attempt = new AbortController();
      const both = AbortSignal.any([signal, attempt.signal]);
      let openedAt: number | undefined;
      const late = clock.setTimeout(() => done("unreachable"), openMs);
      const done = (state: ReachState) => {
        clock.clearTimeout(late);
        if (openedAt !== undefined && clock.now() - openedAt >= steadyMs) this.#failures = 0;
        resolve({ state, wasOpen: openedAt !== undefined });
        attempt.abort();
      };
      const opened = (child: ReturnType<typeof startSsh>, rest: Buffer) => {
        const pipe = new ReachPipe({
          output: child.stdin,
          clock,
          onOpen: (request) => this.#serve(request, signal),
          onMessage: (message) => {
            if (message.type === "ready" && openedAt === undefined) {
              clock.clearTimeout(late);
              openedAt = clock.now();
              this.#pipe = pipe;
              this.#say("open");
            } else if (message.type === "closed")
              done(message.reason === "off" ? "off-at-hub" : "old");
            else if (message.type !== "here") pipe.end(`the word ${message.type}`);
          },
          ended: (problem) => {
            if (problem) log(`Ended the line to the hub: it sent ${problem}`);
            done(problem ? "failed" : "unreachable");
          },
        });
        child.stdout.on("data", (chunk: Buffer) => pipe.receive(chunk));
        both.addEventListener("abort", () => pipe.end(), { once: true });
        pipe.receive(rest);
      };
      openLineToHub(
        question,
        `${JSON.stringify({ reach: reachVersion })}\n`,
        { opened, ended: (why) => done(why ?? "unreachable") },
        { signal: both, start, aliveSeconds: askMs / second, connectSeconds },
      );
    });
  }

  /** Leads a stream to this computer's own SSH server. Whoever asks has no say in where it goes. */
  #serve(request: ForwardRequest, signal: AbortSignal): void {
    const { clock } = this.#options;
    const now = clock.now();
    this.#openings = this.#openings.filter((at) => now - at < openingsMs);
    if (this.#openings.length >= maxOpenings) return request.refuse("limit_reached");
    this.#openings.push(now);
    const refuse = (code: Refusal) => {
      request.refuse(code);
      if (code === "connect_failed") this.#findAgain(signal);
    };
    const server = this.#server;
    if (!server || server.available?.() === false) return refuse("connect_failed");
    connectStream(
      { ...request, refuse },
      {
        target: { host: server.host, port: server.port },
        refusal: () => (server.available?.() === false ? "connect_failed" : undefined),
        clock,
        deadline: now + connectMs,
        readSize,
        socket: this.#options.socket,
        released: () => {},
      },
    );
  }
}
