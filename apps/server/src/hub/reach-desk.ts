import type { Duplex } from "node:stream";
import { join } from "node:path";
import { maxHubMembers, type ForwardRequest, type HubState } from "@whaleshark/protocol";
import { z } from "zod";
import type { Refusal } from "../forward-socket.ts";
import type { SessionClock } from "../timeline.ts";
import { LineReader } from "./mcp-requests.ts";
import { endOnEof, MemberDoor, type MemberDoors, type Caller } from "./member-door.ts";
import { reachSocketName } from "./program.ts";
import { maxFirstLineBytes, ReachPipe, reachVersion, silentMs } from "./reach-pipe.ts";
import { streamPair } from "./stream-pair.ts";

export const maxComputerStreams = 16;
export const maxAllStreams = 64;
/** Longer than a computer takes to reach its own SSH server or give up. */
export const openingMs = 12_000;
export const firstLineMs = 10_000;

const firstByte = "{".charCodeAt(0);
const firstLineSchema = z.strictObject({ reach: z.int().min(1).max(1000) });

export interface ReachDeskOptions {
  doors?: MemberDoors | undefined;
  dataDir: string;
  clock: SessionClock;
  log: (line: string) => void;
  /** The computer whose line in `authorized_keys` this is, while it may use the hub. */
  computerOf: (line: string) => string | undefined;
  /** Whether a computer joined this hub. */
  isMember: (computer: string) => boolean;
  isLeftOut: (computer: string) => boolean;
  changed: () => void;
}

/** Where the hub keeps a line to each computer that joined, and leads the streams of devices there. */
export class ReachDesk {
  readonly #options: ReachDeskOptions;
  readonly #door: MemberDoor;
  readonly #lines = new Map<string, Line>();
  #isOn = false;

  constructor(options: ReachDeskOptions) {
    const { dataDir, clock, log, computerOf } = options;
    this.#options = options;
    this.#door = new MemberDoor({
      doors: options.doors,
      path: join(dataDir, reachSocketName),
      clock,
      log,
      computerOf,
      offers: "The ways through the hub",
      accept: (caller) => this.#accept(caller),
    });
  }

  get state(): NonNullable<HubState["reach"]> {
    const computers = [...this.#lines.values()].flatMap((line) =>
      line.isReady ? [line.computer] : [],
    );
    return { on: this.#isOn, computers: computers.slice(0, maxHubMembers) };
  }

  /** While it is open but not on, it tells the computers that they are not reached through it. */
  open(isOpen: boolean, isOn: boolean): Promise<void> {
    this.#isOn = isOpen && isOn;
    if (!this.#isOn) this.#endLines(() => true);
    return this.#door.open(isOpen);
  }

  /** Ends the line of a computer that was removed, with its streams. */
  remove(computer: string): void {
    this.#lines.get(computer)?.end();
  }

  /** Call it when other computers are left out. */
  leftOutChanged(): void {
    this.#endLines(({ computer }) => this.#options.isLeftOut(computer));
  }

  /** Leads a stream that a device opened to the SSH server of a computer. */
  connect(computer: string, request: ForwardRequest): void {
    const line = this.#lineFor(computer);
    if (typeof line === "string") return request.refuse(line);
    line.connect(request);
  }

  #lineFor(computer: string): Line | Refusal {
    const { isMember, isLeftOut, computerOf } = this.#options;
    if (!this.#isOn || isLeftOut(computer)) return "forwarding_disabled";
    if (!isMember(computer)) return "not_found";
    const line = this.#lines.get(computer);
    if (line && computerOf(line.id) !== computer) line.end();
    if (!line?.isReady) return "offline";
    let all = 0;
    for (const { streams } of this.#lines.values()) all += streams;
    const isFull = line.streams >= maxComputerStreams || all >= maxAllStreams;
    return isFull ? "limit_reached" : line;
  }

  #endLines(which: (line: Line) => boolean): void {
    for (const line of this.#lines.values()) if (which(line)) line.end();
  }

  #accept({ socket, computer, line: id, rest }: Caller): void {
    const { clock, log, changed, isLeftOut } = this.#options;
    this.#lines.get(computer)?.end();
    const line = new Line({
      socket,
      computer,
      id,
      clock,
      refusal: () => (this.#isOn && !isLeftOut(computer) ? undefined : "off"),
      ready: () => {
        log(`The computer ${computer} can be reached through this hub`);
        changed();
      },
      ended: (problem) => {
        if (problem) log(`Ended the line of the computer ${computer}: it sent ${problem}`);
        if (this.#lines.get(computer) === line) this.#lines.delete(computer);
        changed();
      },
    });
    this.#lines.set(computer, line);
    line.receive(rest);
  }
}

interface LineOptions {
  socket: Duplex;
  computer: string;
  id: string;
  clock: SessionClock;
  refusal: () => "off" | undefined;
  ready: () => void;
  ended: (problem?: string) => void;
}

/** The line of one computer. */
class Line {
  readonly computer: string;
  readonly id: string;
  streams = 0;
  readonly #options: LineOptions;
  readonly #first = new LineReader(maxFirstLineBytes);
  #pipe: ReachPipe | undefined;
  #watch: unknown;
  #isEnded = false;

  constructor(options: LineOptions) {
    const { socket, computer, id } = options;
    this.computer = computer;
    this.id = id;
    this.#options = options;
    socket.on("data", (chunk: Buffer) => this.receive(chunk));
    endOnEof(socket, () => this.end());
    socket.once("close", () => this.end());
    this.#watch = options.clock.setTimeout(() => this.end(), firstLineMs);
  }

  get isReady(): boolean {
    return this.#pipe !== undefined && !this.#isEnded;
  }

  receive(chunk: Buffer): void {
    if (this.#isEnded || !chunk.length) return;
    if (this.#pipe) return this.#pipe.receive(chunk);
    if (chunk[0] !== firstByte && !this.#first.size) return this.#end("something else than a line");
    const end = chunk.indexOf(0x0a);
    const lines = this.#first.push(end < 0 ? chunk : chunk.subarray(0, end + 1));
    if (!lines) return this.#end("a first line over the limit");
    if (!lines[0]) return;
    const version = readFirstLine(lines[0]);
    if (version === undefined) return this.#end("something else than its first line");
    const pipe = new ReachPipe({
      output: this.#options.socket,
      clock: this.#options.clock,
      onMessage: ({ type }) => {
        if (type === "there") pipe.send({ type: "here" });
        else this.#end("a word that only a hub says");
      },
      ended: (problem) => this.#end(problem),
    });
    const reason = version === reachVersion ? this.#options.refusal() : "version";
    if (reason) {
      pipe.send({ type: "closed", reason });
      this.#options.socket.end();
      return this.#end(undefined, false);
    }
    this.#pipe = pipe;
    this.#watchSilence(pipe);
    pipe.send({ type: "ready" });
    this.#options.ready();
    pipe.receive(chunk.subarray(end + 1));
  }

  connect(request: ForwardRequest): void {
    const { clock } = this.#options;
    const pipe = this.#pipe!;
    const begun = clock.now();
    let isAccepted = false;
    let isCut = false;
    const [device, computer] = streamPair((end) => {
      isCut = true;
      if (end === 1) handle.reset();
      else if (isAccepted) request.reset();
    });
    let sides = 2;
    const over = () => {
      if (--sides === 0) this.streams--;
    };
    this.streams++;
    const handle = pipe.streams.open(
      { type: "open-ssh" },
      {
        ...computer,
        destroy: () => {
          computer.destroy();
          over();
        },
      },
    );
    const late = clock.setTimeout(() => {
      request.refuse("timed_out");
      if (pipe.heardAt < begun) this.end();
    }, openingMs);
    const left = () => {
      clock.clearTimeout(late);
      if (!isAccepted) handle.reset();
      over();
    };
    request.signal.addEventListener("abort", left, { once: true });
    void handle.result.then((code) => {
      clock.clearTimeout(late);
      if (code !== "ok") return request.refuse(code === "reset" ? "connect_failed" : code);
      if (isCut) return request.reset();
      isAccepted = true;
      request.accept(device);
    });
  }

  end(): void {
    this.#end();
  }

  #end(problem?: string, isCut = true): void {
    if (this.#isEnded) return;
    this.#isEnded = true;
    this.#options.clock.clearTimeout(this.#watch);
    this.#pipe?.end();
    if (isCut) this.#options.socket.destroy();
    this.#options.ended(problem);
  }

  #watchSilence(pipe: ReachPipe): void {
    const { clock } = this.#options;
    clock.clearTimeout(this.#watch);
    this.#watch = clock.setTimeout(
      () => {
        if (clock.now() - pipe.heardAt >= silentMs) this.end();
        else this.#watchSilence(pipe);
      },
      Math.max(1000, pipe.heardAt + silentMs - clock.now()),
    );
  }
}

function readFirstLine(line: Buffer): number | undefined {
  try {
    return firstLineSchema.safeParse(JSON.parse(line.toString("utf8"))).data?.reach;
  } catch {
    return undefined;
  }
}
