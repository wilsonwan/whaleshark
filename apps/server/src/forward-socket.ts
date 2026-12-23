import { Socket, type NetConnectOpts, type SocketConstructorOpts } from "node:net";
import type { ForwardEndpoint, ForwardRequest, StreamResult } from "@whaleshark/protocol";
import type { SessionClock } from "./timeline.ts";

export type ForwardSocketFactory = (options: SocketConstructorOpts) => Socket;
export type Refusal = Exclude<StreamResult, "ok">;

interface Options {
  target: NetConnectOpts;
  clock: SessionClock;
  /** When a connection that is not there yet is given up. */
  deadline: number;
  readSize: number;
  socket?: ForwardSocketFactory;
  /** Asked once more before the stream begins. */
  refusal?: () => Refusal | undefined;
  /** Runs once the socket is gone and the stream is over. */
  released: () => void;
}

/** Connects a stream that a peer asked for to a socket, and answers it with how that went. */
export function connectStream(request: ForwardRequest, options: Options): void {
  const { target, clock, deadline, readSize, released, refusal } = options;
  const create = options.socket ?? ((settings) => new Socket(settings));
  let reader: { limit: number; done: (data: Uint8Array | null) => void } | undefined;
  let rest: Uint8Array = new Uint8Array();
  const give = () => {
    const { limit, done } = reader!;
    const data = rest.subarray(0, limit);
    rest = rest.subarray(limit);
    reader = undefined;
    done(data);
  };
  let socket: Socket;
  try {
    socket = create({
      allowHalfOpen: true,
      onread: {
        buffer: new Uint8Array(readSize),
        callback: (size, buffer) => {
          rest = buffer.subarray(0, size);
          if (reader) give();
          else request.reset();
          return false;
        },
      },
    });
  } catch {
    released();
    return request.refuse("connect_failed");
  }

  let connected = false;
  let ended = false;
  let isReleased = false;
  let drain: (() => void) | undefined;
  const release = () => {
    isReleased = true;
    released();
  };
  const destroy = () => {
    if (drain) socket.off("drain", drain);
    reader = undefined;
    socket.destroy();
  };
  const endpoint: ForwardEndpoint = {
    readSize,
    read: (limit, done) => {
      if (ended) return done(null);
      reader = { limit, done };
      if (rest.length) give();
      else socket.resume();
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
    const done = reader?.done;
    reader = undefined;
    done?.(null);
  });
  socket.once("close", () => {
    if (!request.signal.aborted && !(ended && socket.writableFinished)) failed();
    if (request.signal.aborted) release();
    else request.signal.addEventListener("abort", release, { once: true });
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
    if (request.signal.aborted || isReleased) return;
    socket.pause();
    const code = refusal?.();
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
    socket.connect(target);
  } catch {
    failed();
  }
}
