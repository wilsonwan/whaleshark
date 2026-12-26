import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { SessionClock } from "../../timeline.ts";
import { readAddress } from "../addresses.ts";
import type { OutsideChoice } from "./store.ts";
import type { WayAnswer, WayOrder } from "./wire.ts";

export const proofEveryMs = 5 * 60_000;
export const visitAgainMs = 10_000;
const visits = 3;
export const unansweredVisits = 10;
const noAnswer = new Set(["unreachable", "unanswered"]);
const answerMs = 30_000;
const askMs = 10_000;

/** A number that only the page for guests of this server is told, and the path that asks for it. */
export interface Secret {
  ask: string;
  word: string;
}
export const newSecret = (): Secret => ({
  ask: randomBytes(16).toString("base64url"),
  word: randomBytes(16).toString("base64url"),
});

export const originOf = ({ name, port }: { name: string; port: number }) =>
  `https://${name}${port === 443 ? "" : `:${port}`}`;

/**
 * Asks the public address for the word as a stranger would. Undefined where this computer cannot
 * tell, because the name leads it through the person's own network.
 */
export type AskOutside = (origin: string, secret: Secret) => Promise<boolean | undefined>;

export const askOutside: AskOutside = async (origin, { ask, word }) => {
  try {
    const found = await lookup(new URL(origin).hostname, { all: true });
    if (found.some(({ address }) => readAddress(address)?.audience === "network")) return undefined;
    const signal = AbortSignal.timeout(askMs);
    const response = await fetch(`${origin}/here/${ask}`, { signal, redirect: "error" });
    if (response.ok && Number(response.headers.get("Content-Length")) === word.length)
      return (await response.text()) === word;
    await response.body?.cancel();
    return false;
  } catch {
    return false;
  }
};

export interface ProverOptions {
  hooks?: boolean;
  clock: SessionClock;
  send: (order: WayOrder) => void;
  /** Tells the page for guests what to answer. */
  expect: (secret: Secret) => void;
  /** Whether guests are let in now, so that a visit without any answer is made more often. */
  isOpen: boolean;
  /** Whether everything is as it must be. False comes only after every visit failed. */
  done: (isRight: boolean) => void;
}

/** Looks at what the device serves, and visits the page under its public name. */
export class Prover {
  readonly #options: ProverOptions;
  readonly #choice: Omit<OutsideChoice, "isLeaving"> & { name: string };
  #n = 0;
  #visit = 0;
  #secret: Secret | undefined;
  #timer: unknown;
  #isOver = false;

  constructor(choice: Omit<OutsideChoice, "isLeaving"> & { name: string }, options: ProverOptions) {
    this.#choice = choice;
    this.#options = options;
  }

  start(): void {
    this.#visit = 0;
    this.#look();
  }

  #look(): void {
    this.#wait(answerMs, () => this.#end(false));
    this.#options.send({ kind: "look", n: ++this.#n });
  }

  served({ n, to, port, exact }: Extract<WayAnswer, { kind: "serves" }>): void {
    if (n !== this.#n || this.#secret) return;
    if (!exact || to !== this.#choice.to || port !== this.#choice.port) return this.#end(false);
    this.#go();
  }

  visited({ n, got, problem }: Extract<WayAnswer, { kind: "visited" }>): void {
    if (n !== this.#n || !this.#secret) return;
    const text = Buffer.from(got ?? "", "base64").toString("latin1");
    const isRight =
      text.startsWith("HTTP/1.1 200 ") && text.endsWith(`\r\n\r\n${this.#secret.word}`);
    this.#secret = undefined;
    if (isRight) return this.#end(true);
    const isUnanswered = got === undefined && noAnswer.has(problem ?? "");
    const most = isUnanswered && this.#options.isOpen ? unansweredVisits : visits;
    if (this.#visit >= most) return this.#end(false);
    this.#wait(visitAgainMs, () => (this.#visit < visits ? this.#go() : this.#look()));
  }

  stop(): void {
    this.#isOver = true;
    this.#options.clock.clearTimeout(this.#timer);
  }

  #go(): void {
    this.#visit++;
    this.#secret = newSecret();
    this.#options.expect(this.#secret);
    const { host } = new URL(originOf(this.#choice));
    const text = `${this.#options.hooks ? "POST /hook" : "GET /here"}/${this.#secret.ask} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`;
    this.#wait(answerMs, () => this.#end(false));
    const ask = Buffer.from(text).toString("base64");
    this.#options.send({ kind: "visit", n: ++this.#n, ask });
  }

  #end(isRight: boolean): void {
    this.#options.clock.clearTimeout(this.#timer);
    this.#secret = undefined;
    if (!this.#isOver) this.#options.done(isRight);
  }

  #wait(ms: number, then: () => void): void {
    this.#options.clock.clearTimeout(this.#timer);
    this.#timer = this.#options.clock.setTimeout(then, ms);
  }
}
