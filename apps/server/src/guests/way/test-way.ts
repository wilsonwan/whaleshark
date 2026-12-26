import { PassThrough } from "node:stream";
import { Frames, messageFrame, dataFrame } from "../program/wire.ts";
import type { WayLauncher } from "./launch.ts";
import type { WaySource } from "./source.ts";
import type { WayAnswer, WayOrder, WayProof } from "./wire.ts";

export const wayName = "whaleshark-guests.kite.ts.net";
export const goodProof: WayProof = {
  read: "EACCES",
  list: "EACCES",
  write: "EACCES",
  run: "EPERM",
  connect: "EPERM",
  listen: "EACCES",
  reach: "EACCES",
  fast: "EPERM",
  protocol: "EPERM",
  signal: "EPERM",
};

/** A program outside that a test plays itself. */
export class PlayedWay {
  readonly orders: WayOrder[] = [];
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly data = new Map<number, Buffer[]>();
  killed = false;
  #end: (words: string) => void = () => {};
  readonly ended = new Promise<string>((resolve) => (this.#end = resolve));

  constructor(play: (order: WayOrder, way: PlayedWay) => void) {
    const frames = new Frames(
      {
        control: (message) => {
          this.orders.push(message as WayOrder);
          play(message as WayOrder, this);
        },
        data: (connection, bytes) => {
          const held = this.data.get(connection) ?? [];
          this.data.set(connection, [...held, Buffer.from(bytes)]);
        },
      },
      8 * 1024,
    );
    this.stdin.on("data", (chunk: Buffer) => frames.feed(chunk));
  }

  say(answer: WayAnswer | object): void {
    if (!this.killed) this.stdout.write(messageFrame(answer));
  }

  bytes(connection: number, bytes: Uint8Array): void {
    this.stdout.write(dataFrame(connection, bytes));
  }

  end(): void {
    this.#end("");
  }

  kinds(): string[] {
    return this.orders.map(({ kind }) => kind);
  }

  orderOf<K extends WayOrder["kind"]>(kind: K): Extract<WayOrder, { kind: K }>[] {
    return this.orders.filter((order) => order.kind === kind) as Extract<WayOrder, { kind: K }>[];
  }

  textOf(connection: number): string {
    return Buffer.concat(this.data.get(connection) ?? []).toString("latin1");
  }

  /** Says something about the last order to open. */
  about(kind: "opened" | "shut" | "page", more: object): void {
    this.say({ kind, n: this.orderOf("open").at(-1)?.n ?? 0, ...more });
  }

  /** Says how the device stands. */
  state(state: string, more: object = {}): void {
    this.say({
      kind: "state",
      state,
      online: true,
      https: false,
      funnel: false,
      until: 0,
      ...more,
    });
  }

  runs(more: object = {}): void {
    this.state("running", { name: wayName, https: true, funnel: true, ...more });
  }
}

/** What a test changes of a network that works and lets everything be opened. */
export interface PlayedNetwork {
  isSignedIn: boolean;
  proof: WayProof;
  built: number;
  port: number;
  /** What an answer to `open` is instead of opening. */
  refusal: object | undefined;
  serves: object;
  /** What a visit brings back. By default the word that the page was told. */
  visited: (ask: string) => object;
  /** Told of each order first. True when the test answered it. */
  play: (order: WayOrder, way: PlayedWay) => boolean;
}

export const wayAt = (port: number) => `https://${wayName}${port === 443 ? "" : `:${port}`}`;

export interface PlayedWayLauncher extends WayLauncher {
  ways: PlayedWay[];
  missing: string | undefined;
  network: PlayedNetwork;
}

/** `wordOf` gives the word that the page answers a visit with. */
export function playedWay(
  wordOf: (ask: string) => string | undefined,
  now: () => number,
): PlayedWayLauncher {
  const network: PlayedNetwork = {
    isSignedIn: true,
    proof: goodProof,
    built: now(),
    port: 443,
    refusal: undefined,
    serves: { exact: true },
    visited: (ask) => {
      const path = /^GET \/here\/([\w-]{22}) HTTP\/1\.1\r\nHost: ([^\r]+)\r\n/.exec(ask);
      const word = path?.[2] === new URL(wayAt(network.port)).host && wordOf(path[1] ?? "");
      return word
        ? { got: Buffer.from(`HTTP/1.1 200 OK\r\n\r\n${word}`).toString("base64") }
        : { problem: "unanswered" };
    },
    play: () => false,
  };
  let to = "";
  const play = (order: WayOrder, way: PlayedWay) => {
    if (network.play(order, way)) return;
    switch (order.kind) {
      case "prove":
        return way.say({ kind: "proof", proof: network.proof });
      case "ping":
        return way.say({ kind: "pong", n: order.n });
      case "resume":
        return network.isSignedIn ? way.runs() : way.state("signed-out");
      case "sign-in":
        return way.state("sign-in", { link: "https://login.tailscale.com/a/example" });
      case "sign-out":
        setImmediate(() => {
          way.say({ kind: "signed-out", told: true });
          way.end();
        });
        return;
      case "open":
        if (network.refusal) return way.about("shut", network.refusal);
        ({ to } = order);
        way.say({ kind: "certificate", failed: 0 });
        return way.about("opened", { to, name: order.name, port: network.port });
      case "shut":
        return way.about("shut", { why: "asked" });
      case "look":
        return way.say({ kind: "serves", n: order.n, to, port: network.port, ...network.serves });
      case "visit": {
        const ask = Buffer.from(order.ask, "base64").toString("latin1");
        setImmediate(() => way.say({ kind: "visited", n: order.n, ...network.visited(ask) }));
        return;
      }
      case "close":
      case "sent":
        return;
    }
  };
  const launcher: PlayedWayLauncher = {
    ways: [],
    missing: undefined,
    network,
    problem: () => launcher.missing,
    start() {
      const way = new PlayedWay(play);
      launcher.ways.push(way);
      way.say({
        kind: "ready",
        pid: 4243,
        version: "1.2.3",
        tailscale: "1.106.7",
        built: network.built,
        landlock: 7,
        device: network.isSignedIn,
        moved: false,
      });
      return {
        stdin: way.stdin,
        stdout: way.stdout,
        ended: way.ended,
        check: async () => {},
        kill() {
          way.killed = true;
          way.end();
        },
      };
    },
  };
  return launcher;
}

export const playedSource = (): WaySource & { there: boolean; fetched: number } => {
  const source = {
    there: true,
    fetched: 0,
    problem: () => undefined,
    path: () => (source.there ? "/nowhere/program" : undefined),
    fetch: async () => {
      source.fetched++;
      source.there = true;
      return "/nowhere/program";
    },
  };
  return source;
};

/** For tests in which nobody outside is let in. */
export const noWay: { launcher: WayLauncher; source: WaySource } = {
  launcher: {
    problem: () => "This test has no way in from outside.",
    start: () => {
      throw new Error("This test has no way in from outside");
    },
  },
  source: playedSource(),
};

export function playHooks(tailscale: PlayedWayLauncher) {
  let visit = 0;
  let to = "";
  tailscale.network.play = (order, program) => {
    if (order.kind === "close" && order.connection === 1) {
      program.say({
        kind: "visited",
        hooks: true,
        n: visit,
        got: Buffer.from(program.textOf(1)).toString("base64"),
      });
      return true;
    }
    if (!order.hooks) return false;
    if (order.kind === "open") {
      to = order.to;
      program.say({ kind: "opened", hooks: true, n: order.n, to, name: wayName, port: 8443 });
    } else if (order.kind === "look")
      program.say({ kind: "serves", hooks: true, n: order.n, to, port: 8443, exact: true });
    else if (order.kind === "visit") {
      visit = order.n;
      program.say({
        kind: "connection",
        hooks: true,
        connection: 1,
        address: "100.64.0.2",
        own: true,
      });
      program.bytes(1, Buffer.from(order.ask, "base64"));
    }
    return true;
  };
}
