import type { BuiltInSsh } from "./phones/built-in-ssh.ts";
import type { LookupFunction } from "node:net";
import {
  maxForwardStreams,
  phoneSshPort,
  reservedStreamBytes,
  type ForwardRequest,
  type StreamOpen,
} from "@whaleshark/protocol";
import { connectStream, type ForwardSocketFactory } from "./forward-socket.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";
import { MethodError } from "./method-error.ts";

interface Options {
  builtInSsh?: Pick<BuiltInSsh, "endpoint"> | undefined;
  sessions: Pick<Sessions, "check" | "isArchived">;
  allowed(): boolean;
  clock: SessionClock;
  socket?: ForwardSocketFactory;
  fail(error: unknown): void;
}

interface Reservation {
  /** Undefined for a phone. */
  session?: string;
  request: ForwardRequest;
}

const connectMs = 10000;
const perSession = 16;
const perPhones = 32;

/** A program that listens on `localhost` may have only one of the two, and not always the first. */
export const loopback: LookupFunction = (_host, _options, found) =>
  found(null, [
    { address: "127.0.0.1", family: 4 },
    { address: "::1", family: 6 },
  ]);

export class PortForwards {
  #options: Options;
  #slots = new Set<Reservation>();

  constructor(options: Options) {
    this.#options = options;
  }

  /** Of one session, or of all sessions. The streams of phones stay. */
  cancel(session?: string): void {
    for (const slot of this.#slots) {
      if (slot.session !== undefined && (session ?? slot.session) === slot.session)
        slot.request.reset();
    }
  }

  count(session: string) {
    return [...this.#slots].filter((slot) => slot.session === session).length;
  }

  #refusal(session: string | undefined) {
    if (session === undefined) return;
    const { sessions } = this.#options;
    if (!this.#options.allowed()) return "forwarding_disabled";
    try {
      sessions.check(session);
      if (sessions.isArchived(session)) return "session_archived";
    } catch (error) {
      if (!(error instanceof MethodError && error.code === "not_found")) this.#options.fail(error);
      return "not_found";
    }
  }

  open(open: StreamOpen, request: ForwardRequest): void {
    if (open.type !== "open" && open.type !== "open-phones")
      return request.refuse("invalid_params");
    const builtIn = open.type === "open-phones" ? this.#options.builtInSsh : undefined;
    const endpoint = builtIn?.endpoint;
    if (builtIn && !endpoint) return request.refuse("connect_failed");
    const { session, port, family } =
      open.type === "open"
        ? open
        : { session: undefined, port: endpoint?.port ?? phoneSshPort, family: 4 };
    const { clock } = this.#options;
    const deadline = clock.now() + connectMs;
    const refusal = this.#refusal(session);
    if (refusal) return request.refuse(refusal);
    if (
      this.#slots.size >= maxForwardStreams ||
      [...this.#slots].filter((slot) => slot.session === session).length >=
        (session === undefined ? perPhones : perSession)
    )
      return request.refuse("limit_reached");
    if (request.signal.aborted) return;
    const slot = { session, request };
    this.#slots.add(slot);
    connectStream(request, {
      target: family
        ? { host: family === 6 ? "::1" : "127.0.0.1", port, family, autoSelectFamily: false }
        : { host: "localhost", port, lookup: loopback, autoSelectFamily: true },
      clock,
      deadline,
      readSize: reservedStreamBytes,
      socket: this.#options.socket,
      refusal: () => (builtIn?.endpoint !== endpoint ? "connect_failed" : this.#refusal(session)),
      released: () => this.#slots.delete(slot),
    });
  }
}
