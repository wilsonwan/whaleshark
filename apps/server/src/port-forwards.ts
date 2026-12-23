import { Socket, type LookupFunction, type SocketConstructorOpts } from "node:net";
import {
  maxForwardStreams,
  phoneSshPort,
  reservedStreamBytes,
  type ForwardEndpoint,
  type ForwardRequest,
  type StreamOpen,
} from "@whaleshark/protocol";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";
import { MethodError } from "./method-error.ts";

export type ForwardSocketFactory = (options: SocketConstructorOpts) => Socket;

interface Options {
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
    const { session, port } =
      open.type === "open" ? open : { session: undefined, port: phoneSshPort };
    const { clock, socket: create = (options) => new Socket(options) } = this.#options;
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
    let read: ((data: Uint8Array | null) => void) | undefined;
    let socket: Socket;
    try {
      socket = create({
        allowHalfOpen: true,
        onread: {
          buffer: new Uint8Array(reservedStreamBytes),
          callback: (size, buffer) => {
            const done = read;
            read = undefined;
            if (done) done(buffer.subarray(0, size));
            else request.reset();
            return false;
          },
        },
      });
    } catch {
      this.#slots.delete(slot);
      return request.refuse("connect_failed");
    }

    let connected = false;
    let ended = false;
    let drain: (() => void) | undefined;
    const destroy = () => {
      if (drain) socket.off("drain", drain);
      read = undefined;
      socket.destroy();
    };
    const endpoint: ForwardEndpoint = {
      readSize: reservedStreamBytes,
      read: (_, done) => {
        if (ended) return done(null);
        read = done;
        socket.resume();
      },
      write: (bytes, done) => {
        socket.write(bytes, (error) => {
          if (request.signal.aborted) return;
          if (error) request.reset();
          else if (socket.writableNeedDrain) {
            drain = () => {
              drain = undefined;
              done();
            };
            socket.once("drain", drain);
          } else done();
        });
      },
      end: (done) => {
        socket.end(done);
      },
      destroy,
    };
    const failed = () => {
      if (connected) request.reset();
      else request.refuse(clock.now() >= deadline ? "timed_out" : "connect_failed");
    };
    socket.on("error", failed);
    socket.once("end", () => {
      ended = true;
      const done = read;
      read = undefined;
      done?.(null);
    });
    socket.once("close", () => {
      if (!request.signal.aborted && !(ended && socket.writableFinished)) failed();
      if (request.signal.aborted) this.#slots.delete(slot);
      else request.signal.addEventListener("abort", () => this.#slots.delete(slot), { once: true });
    });
    const remaining = deadline - clock.now();
    if (remaining <= 0 || request.signal.aborted) {
      destroy();
      return request.refuse("timed_out");
    }
    const timer = clock.setTimeout(() => request.refuse("timed_out"), remaining);
    const cancel = () => {
      clock.clearTimeout(timer);
      destroy();
    };
    request.signal.addEventListener("abort", cancel, { once: true });
    socket.once("connect", () => {
      if (request.signal.aborted || !this.#slots.has(slot)) return;
      socket.pause();
      const code = this.#refusal(session);
      if (clock.now() >= deadline) return request.refuse("timed_out");
      if (code) return request.refuse(code);
      if (socket.destroyed || request.signal.aborted) return failed();
      clock.clearTimeout(timer);
      request.signal.removeEventListener("abort", cancel);
      connected = true;
      request.accept(endpoint);
    });
    try {
      if (request.signal.aborted || clock.now() >= deadline) return request.refuse("timed_out");
      socket.connect(
        session === undefined
          ? { host: "127.0.0.1", port, family: 4, autoSelectFamily: false }
          : { host: "localhost", port, lookup: loopback, autoSelectFamily: true },
      );
    } catch {
      failed();
    }
  }
}
