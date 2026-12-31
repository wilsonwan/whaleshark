import { Socket } from "node:net";
import { MoveStream, moveGreeting } from "./move-stream.ts";
import type { Duplex } from "node:stream";
import { join } from "node:path";
import type { ListedComputer } from "@whaleshark/protocol";
import { LineReader } from "../hub/mcp-requests.ts";
import { MemberDoor, type MemberDoors, type Caller } from "../hub/member-door.ts";
import { linksSocketName } from "../hub/program.ts";
import type { SessionClock } from "../timeline.ts";
import {
  linkVersion,
  maxLinkLineBytes,
  readAsked,
  readGreeting,
  silentMs,
  toolsVersion,
  written,
  type Asked,
  type News,
  type Said,
} from "./wire.ts";
import type { Visitors } from "./visitors.ts";

const greetingMs = 10_000;
/** The most lines that one computer may send in a minute. More of them end its line. */
export const maxLinesPerMinute = 600;
/** The most that waits for a computer that does not read. */
const maxUnsentBytes = 1024 * 1024;

export interface TakerOptions {
  doors?: MemberDoors | undefined;
  ready?: () => boolean;
  move?: (computer: string, stream: MoveStream) => Promise<void>;
  dataDir: string;
  clock: SessionClock;
  log: (line: string) => void;
  /** The computer whose line in `authorized_keys` this is, while it may use this one. */
  computerOf: (line: string) => string | undefined;
  /** A computer came or left. */
  seen: (computer: string) => void;
  /** Where this computer can be reached now. */
  addresses: () => Promise<ListedComputer["addresses"]>;
  /** The person ended the link at the computer that asks. */
  ended: (computer: string) => void;
  run: Visitors["run"];
  modes: Visitors["modes"];
  /** Where all sessions stand that the computer started. */
  all: Visitors["all"];
}

/** Where the computers arrive whose agents may use this one. */
export class Taker {
  readonly #options: TakerOptions;
  readonly #pending = new Map<Duplex, string>();
  readonly #door: MemberDoor;
  readonly #lines = new Map<string, TakenLine>();

  constructor(options: TakerOptions) {
    this.#options = options;
    this.#door = new MemberDoor({
      doors: options.doors,
      path: join(options.dataDir, linksSocketName),
      clock: options.clock,
      log: options.log,
      computerOf: options.computerOf,
      offers: "The links to other computers",
      accept: (caller) => this.#accept(caller),
    });
  }

  open(isOpen: boolean): Promise<void> {
    if (!isOpen) for (const socket of this.#pending.keys()) socket.destroy();
    if (!isOpen) for (const line of this.#lines.values()) line.end();
    return this.#door.open(isOpen);
  }

  /** Ends the line of a computer that may not use this one any more, and tells it why. */
  remove(computer: string): void {
    for (const [socket, id] of this.#pending) if (id === computer) socket.destroy();
    this.#lines.get(computer)?.leave();
  }

  /** Lost when the computer is away: it hears where all its sessions stand when it comes back. */
  tell(computer: string, news: News): void {
    this.#lines.get(computer)?.tell(news);
  }

  isHere(computer: string): boolean {
    return this.#lines.has(computer);
  }

  #accept(caller: Caller) {
    const { socket, computer, rest, line } = caller;
    const { clock, move, computerOf } = this.#options;
    this.#pending.set(socket, computer);
    const late = clock.setTimeout(() => socket.destroy(), greetingMs);
    socket.once("close", () => {
      clock.clearTimeout(late);
      this.#pending.delete(socket);
    });
    const first = (bytes: Buffer) => {
      clock.clearTimeout(late);
      if (socket.destroyed || computerOf(line) !== computer) return void socket.destroy();
      if (bytes[0] !== moveGreeting.charCodeAt(0)) {
        this.#pending.delete(socket);
        return this.#work({ ...caller, rest: bytes });
      }
      socket.pause();
      if (!move) return void socket.destroy();
      const stream = new MoveStream(socket, socket, bytes.subarray(1));
      void move(computer, stream)
        .catch(() => {})
        .finally(() => stream.close());
    };
    if (rest.length) first(rest);
    else socket.once("data", first);
  }

  #work({ socket, computer, line, rest }: Caller): void {
    const { clock, log, seen, ended, computerOf, addresses, run, modes, all } = this.#options;
    this.#lines.get(computer)?.end();
    const taken = new TakenLine({
      socket,
      moves: () => !!this.#options.ready?.(),
      clock,
      isAllowed: () => computerOf(line) === computer,
      left: () => ended(computer),
      addresses,
      run: (asked, signal) => run(computer, asked, signal),
      modes: (claims) => modes(computer, claims),
      all: () => all(computer),
      over: (problem) => {
        if (problem) log(`Ended the line of the linked computer ${computer}: it sent ${problem}`);
        if (this.#lines.get(computer) !== taken) return;
        this.#lines.delete(computer);
        seen(computer);
      },
    });
    this.#lines.set(computer, taken);
    seen(computer);
    taken.receive(rest);
  }
}

interface TakenLineOptions extends Pick<TakerOptions, "addresses"> {
  moves: () => boolean;
  socket: Duplex;
  clock: SessionClock;
  isAllowed: () => boolean;
  left: () => void;
  run: (asked: Parameters<Visitors["run"]>[1], signal: AbortSignal) => ReturnType<Visitors["run"]>;
  modes: (claims: unknown[]) => void;
  all: () => ReturnType<Visitors["all"]>;
  over: (problem?: string) => void;
}

class TakenLine {
  readonly #options: TakenLineOptions;
  readonly #reader = new LineReader(maxLinkLineBytes);
  readonly #calls = new Map<number, AbortController>();
  /** What both understand, once the other one said its first line. */
  #version = 0;
  #isOver = false;
  #told = "";
  readonly #inventory = new Map<string, News>();
  #watch: unknown;
  #minute = { from: 0, lines: 0 };

  constructor(options: TakenLineOptions) {
    this.#options = options;
    const { socket } = options;
    socket.on("data", (chunk: Buffer) => this.receive(chunk));
    socket.once("end", () => this.end());
    socket.once("close", () => this.end());
    this.#expect(greetingMs);
  }

  receive(chunk: Buffer): void {
    if (this.#isOver || !chunk.length) return;
    const lines = this.#reader.push(chunk);
    if (!lines) return this.end("a line over the limit");
    for (const line of lines) {
      if (this.#isOver) return;
      this.#take(line);
    }
  }

  leave(): void {
    this.#send({ is: "ended" });
    this.end();
  }

  end(problem?: string): void {
    if (this.#isOver) return;
    this.#isOver = true;
    const { socket, clock, over } = this.#options;
    clock.clearTimeout(this.#watch);
    for (const call of this.#calls.values()) call.abort();
    this.#calls.clear();
    if (socket instanceof Socket) socket.destroySoon();
    else socket.end();
    over(problem);
  }

  #take(line: Buffer): void {
    const { clock, isAllowed, left, modes } = this.#options;
    const now = clock.now();
    if (now - this.#minute.from >= 60_000) this.#minute = { from: now, lines: 0 };
    if (++this.#minute.lines > maxLinesPerMinute) return this.end("too many lines");
    if (!isAllowed()) return this.end();
    this.#expect(silentMs);
    if (!this.#version) return this.#greet(readGreeting(line));
    const asked = readAsked(line);
    if (!asked) return this.end("a word that is not known");
    switch (asked.do) {
      case "here":
        this.#send({ is: "here", ...(this.#options.moves() && { moves: true as const }) });
        return void this.#tellAddresses();
      case "ask":
        return this.#ask(asked);
      case "cancel":
        this.#calls.get(asked.id)?.abort();
        return;
      case "modes":
        return modes(asked.claims);
      case "end":
        this.end();
        left();
    }
  }

  tell(news: News): void {
    if (this.#inventory.has(news.session)) this.#inventory.set(news.session, news);
    else if (this.#version >= toolsVersion) this.#send({ is: "news", news });
  }

  #greet(version: number | undefined): void {
    if (version === undefined) return this.end("something else than its first line");
    this.#version = Math.min(version, linkVersion);
    this.#send({
      is: "open",
      link: this.#version,
      ...(this.#options.moves() && { moves: true as const }),
    });
    void this.#tellAddresses();
    if (this.#version < toolsVersion) return;
    for (const news of this.#options.all()) this.#inventory.set(news.session, news);
    this.#sendInventory(this.#inventory.size);
  }

  #sendInventory(count: number): void {
    const { socket } = this.#options;
    for (const [id, news] of this.#inventory) {
      if (this.#isOver || socket.destroyed) return;
      if (socket.writableNeedDrain) {
        socket.once("drain", () => this.#sendInventory(count));
        return;
      }
      this.#inventory.delete(id);
      this.#send({ is: "news", news });
    }
    this.#send({ is: "told", count });
  }

  #ask({ id, ...asked }: Extract<Asked, { do: "ask" }>): void {
    if (this.#calls.has(id)) return this.end("the number of a call that runs");
    const call = new AbortController();
    this.#calls.set(id, call);
    void this.#options.run(asked, call.signal).then((outcome) => {
      if (this.#calls.get(id) !== call) return;
      this.#calls.delete(id);
      if (!this.#options.isAllowed()) return this.end();
      this.#send(
        "error" in outcome
          ? { is: "refusal", id, error: outcome.error }
          : { is: "answer", id, text: outcome.text },
      );
    });
  }

  async #tellAddresses(): Promise<void> {
    const addresses = await this.#options.addresses();
    const told = JSON.stringify(addresses);
    if (!addresses.length || told === this.#told) return;
    this.#told = told;
    this.#send({ is: "at", addresses });
  }

  #send(message: Said): void {
    const { socket } = this.#options;
    if (this.#isOver || socket.destroyed) return;
    if (socket.writableLength > maxUnsentBytes) return this.end("nothing, and read nothing");
    socket.write(written(message));
  }

  #expect(ms: number): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#watch);
    this.#watch = clock.setTimeout(() => this.end(), ms);
  }
}
