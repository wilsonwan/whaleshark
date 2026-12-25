import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { pipeline, type Duplex, type Readable, type Writable } from "node:stream";
import type { ForwardRequest } from "@whaleshark/protocol";
import {
  atEachAddress,
  openLineToHub,
  type NoLine,
  type startSsh,
  type WayToHub,
} from "../hub/courier.ts";
import { leadLine, maxLeadLineBytes, readLeadAnswer } from "../hub/lead-desk.ts";
import { openLead } from "../hub/lead-stream.ts";
import { LineReader } from "../hub/mcp-requests.ts";
import { hubLeadWord } from "../hub/program.ts";
import type { SessionClock } from "../timeline.ts";

const openMs = 30_000;

export interface HubWayOptions {
  clock: SessionClock;
  /** How this computer reaches its hub, once it joined. */
  way: () => WayToHub | undefined;
  /** Leads there itself while this computer is the hub. */
  connect: () => ((computer: string, request: ForwardRequest) => void) | undefined;
  start?: typeof startSsh | undefined;
}

/** A port of this computer that leads one `ssh` to the SSH server of a computer, and then closes. */
export interface Entrance {
  port: number;
  close: () => void;
}

/** Both directions of a stream to the SSH server of a computer. */
interface Led {
  from: Readable;
  to: Writable;
  end: () => void;
}

const ledBy = (duplex: Duplex): Led => ({
  from: duplex,
  to: duplex,
  end: () => duplex.destroy(),
});

/** Leads through the hub to a computer that this one cannot reach directly. */
export class HubWay {
  readonly #options: HubWayOptions;

  constructor(options: HubWayOptions) {
    this.#options = options;
  }

  /** Undefined when the hub does not lead there now. */
  async open(computer: string, signal: AbortSignal): Promise<Entrance | undefined> {
    const connect = this.#options.connect();
    const led = connect
      ? await this.#lead(connect, computer, signal)
      : await this.#ask(computer, signal);
    if (!led) return undefined;
    if (signal.aborted) {
      led.end();
      return undefined;
    }
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      server.close();
      socket.on("error", () => {});
      const ended = () => {
        socket.destroy();
        led.end();
      };
      pipeline(socket, led.to, ended);
      pipeline(led.from, socket, ended);
    });
    server.maxConnections = 1;
    const close = () => {
      server.close();
      led.end();
    };
    signal.addEventListener("abort", close, { once: true });
    server.listen({ host: "127.0.0.1", port: 0 });
    try {
      await once(server, "listening", { signal });
    } catch {
      close();
      return undefined;
    }
    return { port: (server.address() as AddressInfo).port, close };
  }

  async #lead(
    connect: NonNullable<ReturnType<HubWayOptions["connect"]>>,
    computer: string,
    signal: AbortSignal,
  ): Promise<Led | undefined> {
    const led = await openLead((request) => connect(computer, request), signal);
    return typeof led === "string" ? undefined : ledBy(led);
  }

  async #ask(computer: string, signal: AbortSignal): Promise<Led | undefined> {
    const way = this.#options.way();
    if (!way) return undefined;
    let led: Led | undefined;
    await atEachAddress(
      way,
      async (address, connectSeconds) => {
        const question = { way, address, word: hubLeadWord };
        const got = await this.#try(question, computer, { signal, connectSeconds });
        if (typeof got === "string") return { state: got };
        led = got;
        return { state: "open", wasOpen: true };
      },
      signal,
    );
    return led;
  }

  #try(
    question: Parameters<typeof openLineToHub>[0],
    computer: string,
    { signal, connectSeconds }: { signal: AbortSignal; connectSeconds: number },
  ): Promise<Led | NoLine> {
    const { clock, start } = this.#options;
    return new Promise((resolve) => {
      const attempt = new AbortController();
      const late = clock.setTimeout(() => done("unreachable"), openMs);
      const done = (outcome: Led | NoLine) => {
        clock.clearTimeout(late);
        if (typeof outcome === "string") attempt.abort();
        resolve(outcome);
      };
      const opened = (child: ReturnType<typeof startSsh>, rest: Buffer) => {
        const reader = new LineReader(maxLeadLineBytes);
        const receive = (chunk: Buffer) => {
          const end = chunk.indexOf(0x0a);
          const lines = reader.push(end < 0 ? chunk : chunk.subarray(0, end + 1));
          if (!lines) return done("failed");
          if (!lines[0]) return;
          child.stdout.off("data", receive);
          child.stdout.pause();
          if (readLeadAnswer(lines[0]) !== "ok") return done("not-running");
          const more = chunk.subarray(end + 1);
          if (more.length) child.stdout.unshift(more);
          done({ from: child.stdout, to: child.stdin, end: () => attempt.abort() });
        };
        child.stdout.on("data", receive);
        if (rest.length) receive(rest);
      };
      openLineToHub(
        question,
        leadLine(computer),
        { opened, ended: (why) => done(why ?? "unreachable") },
        { signal: AbortSignal.any([signal, attempt.signal]), start, connectSeconds },
      );
    });
  }
}
