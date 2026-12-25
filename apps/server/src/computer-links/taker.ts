import type { Socket } from "node:net";
import { join } from "node:path";
import type { ListedComputer } from "@whaleshark/protocol";
import { LineReader } from "../hub/mcp-requests.ts";
import { MemberDoor, type Caller } from "../hub/member-door.ts";
import { linksSocketName } from "../hub/program.ts";
import type { SessionClock } from "../timeline.ts";
import {
  linkVersion,
  maxLinkLineBytes,
  readAsked,
  readGreeting,
  silentMs,
  written,
  type Said,
} from "./wire.ts";

const greetingMs = 10_000;
/** The most lines that one computer may send in a minute. More of them end its line. */
export const maxLinesPerMinute = 600;
/** The most that waits for a computer that does not read. */
const maxUnsentBytes = 1024 * 1024;

export interface TakerOptions {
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
}

/** Where the computers arrive whose agents may use this one. */
export class Taker {
  readonly #options: TakerOptions;
  readonly #door: MemberDoor;
  readonly #lines = new Map<string, TakenLine>();

  constructor(options: TakerOptions) {
    this.#options = options;
    this.#door = new MemberDoor({
      path: join(options.dataDir, linksSocketName),
      clock: options.clock,
      log: options.log,
      computerOf: options.computerOf,
      offers: "The links to other computers",
      accept: (caller) => this.#accept(caller),
    });
  }

  open(isOpen: boolean): Promise<void> {
    if (!isOpen) for (const line of this.#lines.values()) line.end();
    return this.#door.open(isOpen);
  }

  /** Ends the line of a computer that may not use this one any more, and tells it why. */
  remove(computer: string): void {
    this.#lines.get(computer)?.leave();
  }

  isHere(computer: string): boolean {
    return this.#lines.has(computer);
  }

  #accept({ socket, computer, line, rest }: Caller): void {
    const { clock, log, seen, ended, computerOf, addresses } = this.#options;
    this.#lines.get(computer)?.end();
    const taken = new TakenLine({
      socket,
      clock,
      isAllowed: () => computerOf(line) === computer,
      left: () => ended(computer),
      addresses,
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
  socket: Socket;
  clock: SessionClock;
  isAllowed: () => boolean;
  left: () => void;
  over: (problem?: string) => void;
}

class TakenLine {
  readonly #options: TakenLineOptions;
  readonly #reader = new LineReader(maxLinkLineBytes);
  #isGreeted = false;
  #isOver = false;
  #told = "";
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
    socket.destroySoon();
    over(problem);
  }

  #take(line: Buffer): void {
    const { clock, isAllowed, left } = this.#options;
    const now = clock.now();
    if (now - this.#minute.from >= 60_000) this.#minute = { from: now, lines: 0 };
    if (++this.#minute.lines > maxLinesPerMinute) return this.end("too many lines");
    if (!isAllowed()) return this.end();
    this.#expect(silentMs);
    if (!this.#isGreeted) {
      const version = readGreeting(line);
      if (version === undefined) return this.end("something else than its first line");
      this.#isGreeted = true;
      this.#send({ is: "open", link: Math.min(version, linkVersion) });
      return void this.#tellAddresses();
    }
    const asked = readAsked(line);
    if (!asked) return this.end("a word that is not known");
    if (asked.do === "here") {
      this.#send({ is: "here" });
      return void this.#tellAddresses();
    }
    this.end();
    left();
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
