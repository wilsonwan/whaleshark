import { randomBytes } from "node:crypto";
import {
  accessLifetimeMs,
  errorCode,
  maxAccessRequests,
  type AccessOutcome,
  type AccessRequest,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { Transfers } from "../connection.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import type { SessionClock } from "../timeline.ts";

const maxOffersPerRequest = 32;
const maxAgreedCommitments = 32;

type Peer = Pick<Call, "transfers" | "sendEvent">;

interface Waiting {
  id: string;
  owner: Peer;
  commitment: string;
  computers: string[];
  ends: number;
  timer: unknown;
  offers: number;
  opened?: AccessRequest["opened"];
}

const gone = () => new MethodError(errorCode.requestClosed, "The request is over.");

/**
 * Carries the requests of devices without access between the apps connected to this server. It
 * lets nobody in: the app of the person who answers does that at each computer itself.
 */
export class AccessRequests {
  readonly #clock: SessionClock;
  readonly #waiting = new Map<string, Waiting>();
  readonly #followers = new Map<Transfers, Peer>();
  readonly #agreed = new Map<string, { value: string; ends: number }>();

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  ask({ commitment, computers }: ParsedParams<"access.ask">, call: Peer): Result<"access.ask"> {
    for (const waiting of this.#of(call.transfers)) this.#close(waiting);
    if (this.#waiting.size >= maxAccessRequests)
      throw new MethodError(errorCode.busy, "Too many devices are asking at this computer.");
    const id = randomBytes(16).toString("hex");
    const waiting: Waiting = {
      id,
      owner: { transfers: call.transfers, sendEvent: call.sendEvent },
      commitment,
      computers,
      ends: this.#clock.now() + accessLifetimeMs,
      timer: this.#clock.setTimeout(
        () => this.#end(waiting, { done: [], problems: [] }),
        accessLifetimeMs,
      ),
      offers: 0,
    };
    this.#waiting.set(id, waiting);
    this.#changed();
    return { request: id, expiresInMs: accessLifetimeMs };
  }

  open({ request, ...opened }: ParsedParams<"access.open">, { transfers }: Peer): void {
    const waiting = this.#waiting.get(request);
    if (waiting?.owner.transfers !== transfers || waiting.opened) throw gone();
    waiting.opened = opened;
    this.#changed();
  }

  cancel({ request }: ParsedParams<"access.cancel">, { transfers }: Peer): void {
    const waiting = this.#waiting.get(request);
    if (waiting?.owner.transfers === transfers) this.#close(waiting);
  }

  offer({ request, value }: ParsedParams<"access.offer">, { transfers }: Peer): void {
    const waiting = this.#carried(request, transfers);
    if (waiting.opened) return;
    if (++waiting.offers > maxOffersPerRequest)
      throw new MethodError(errorCode.busy, "Too many devices answer this request.");
    waiting.owner.sendEvent("access.offered", { request, value });
  }

  answer({ request, ...outcome }: ParsedParams<"access.answer">, { transfers }: Peer): void {
    const waiting = this.#carried(request, transfers);
    if (!waiting.opened) throw gone();
    this.#end(waiting, outcome);
  }

  agree({ commitment, value }: ParsedParams<"access.agree">): Result<"access.agree"> {
    const now = this.#clock.now();
    for (const [other, { ends }] of this.#agreed) if (ends <= now) this.#agreed.delete(other);
    const standing = this.#agreed.get(commitment);
    if (standing) return { value: standing.value };
    const [oldest] = this.#agreed.keys();
    if (oldest !== undefined && this.#agreed.size >= maxAgreedCommitments)
      this.#agreed.delete(oldest);
    this.#agreed.set(commitment, { value, ends: now + accessLifetimeMs });
    return { value };
  }

  subscribe(call: Peer & Pick<Call, "subscribe">): Result<"access.subscribe"> {
    const { transfers, sendEvent } = call;
    const peer = { transfers, sendEvent };
    call.subscribe("access", () => {
      if (this.#followers.get(transfers) === peer) this.#followers.delete(transfers);
    });
    this.#followers.set(transfers, peer);
    return { requests: this.#listFor(transfers) };
  }

  disconnected(transfers: Transfers): void {
    for (const waiting of this.#of(transfers)) this.#close(waiting);
  }

  stop(): void {
    for (const { timer } of this.#waiting.values()) this.#clock.clearTimeout(timer);
    this.#waiting.clear();
  }

  #of(transfers: Transfers): Waiting[] {
    return [...this.#waiting.values()].filter(({ owner }) => owner.transfers === transfers);
  }

  #carried(request: string, transfers: Transfers): Waiting {
    const waiting = this.#waiting.get(request);
    if (!waiting || waiting.owner.transfers === transfers) throw gone();
    return waiting;
  }

  #end(waiting: Waiting, outcome: AccessOutcome): void {
    waiting.owner.sendEvent("access.ended", { request: waiting.id, ...outcome });
    this.#close(waiting);
  }

  #close(waiting: Waiting): void {
    if (!this.#waiting.delete(waiting.id)) return;
    this.#clock.clearTimeout(waiting.timer);
    this.#changed();
  }

  #listFor(transfers: Transfers): AccessRequest[] {
    const now = this.#clock.now();
    return [...this.#waiting.values()]
      .filter(({ owner }) => owner.transfers !== transfers)
      .map(({ id, commitment, computers, ends, opened }) => ({
        request: id,
        commitment,
        computers,
        expiresInMs: Math.max(0, ends - now),
        ...(opened && { opened }),
      }));
  }

  #changed(): void {
    for (const { transfers, sendEvent } of this.#followers.values())
      sendEvent("access.changed", { requests: this.#listFor(transfers) });
  }
}
