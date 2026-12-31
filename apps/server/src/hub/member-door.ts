import { basename } from "node:path";
import type { Duplex } from "node:stream";
import { rmSync } from "node:fs";
import { type Server, Socket } from "node:net";
import { osReason } from "../exit.ts";
import { listen, socketIdentity } from "../socket.ts";
import type { SessionClock } from "../timeline.ts";
import { LineReader } from "./mcp-requests.ts";
import { memberIn } from "./program.ts";

const greetingMs = 5000;
const maxGreetingBytes = 64;

/** A computer that joined, at the socket its key's program leads to. */
export interface Caller {
  socket: Duplex;
  computer: string;
  /** The id of its line in `authorized_keys`. */
  line: string;
  /** What it sent already. */
  rest: Buffer;
}

export function endOnEof(socket: Duplex, ended: () => void) {
  socket.once("end", () => {
    if (socket instanceof Socket || socket.destroyed) ended();
    else socket.end(ended);
  });
}

export type MemberDoors = Map<string, (line: string) => ((socket: Duplex) => void) | undefined>;

export interface MemberDoorOptions {
  doors?: MemberDoors | undefined;
  path: string;
  clock: SessionClock;
  log: (line: string) => void;
  /** The computer whose line in `authorized_keys` this is, while it may use the hub. */
  computerOf: (line: string) => string | undefined;
  accept: (caller: Caller) => void;
  /** What stands behind the door, for the log. */
  offers: string;
  /** Runs before the door opens. */
  prepare?: () => void;
}

/** A socket of the hub that only the programs of the computers that joined connect to. */
export class MemberDoor {
  readonly #options: MemberDoorOptions;
  /** Connections that did not say yet whose they are. */
  readonly #nameless = new Set<Socket>();
  #changing: Promise<void> = Promise.resolve();
  #server: Server | undefined;
  #isOpen = false;

  constructor(options: MemberDoorOptions) {
    this.#options = options;
  }

  open(isOpen: boolean): Promise<void> {
    const { path, prepare, log, offers } = this.#options;
    const { doors, computerOf, accept } = this.#options;
    if (doors) {
      const name = basename(path);
      if (!isOpen) doors.delete(name);
      else if (!doors.has(name)) {
        try {
          prepare?.();
          doors.set(name, (line) => {
            const computer = computerOf(line);
            if (computer === undefined) return;
            return (socket) => accept({ socket, computer, line, rest: Buffer.alloc(0) });
          });
        } catch (error) {
          log(`${offers} are not offered: ${osReason(error)}`);
        }
      }
      return Promise.resolve();
    }
    this.#isOpen = isOpen;
    if (!isOpen) for (const socket of this.#nameless) socket.destroy();
    this.#changing = this.#changing
      .then(async () => {
        if (isOpen === (this.#server !== undefined)) return;
        if (isOpen) {
          if (socketIdentity(path)) rmSync(path);
          prepare?.();
          this.#server = (await listen(path, (socket) => this.#greet(socket))).server;
          return;
        }
        this.#server?.close();
        this.#server = undefined;
      })
      .catch((error: unknown) => log(`${offers} are not offered: ${osReason(error)}`));
    return this.#changing;
  }

  #greet(socket: Socket): void {
    const { clock, computerOf, accept } = this.#options;
    socket.on("error", () => {});
    if (!this.#isOpen) return void socket.destroy();
    this.#nameless.add(socket);
    const reader = new LineReader(maxGreetingBytes);
    const late = clock.setTimeout(() => socket.destroy(), greetingMs);
    socket.once("close", () => {
      clock.clearTimeout(late);
      this.#nameless.delete(socket);
    });
    const greet = (chunk: Buffer) => {
      if (socket.destroyed) return;
      const end = chunk.indexOf(0x0a);
      const lines = reader.push(end < 0 ? chunk : chunk.subarray(0, end + 1));
      if (lines === undefined) return void socket.destroy();
      if (!lines[0]) return;
      socket.off("data", greet);
      clock.clearTimeout(late);
      const line = memberIn(lines[0].toString("latin1"));
      const computer = line === undefined ? undefined : computerOf(line);
      if (line === undefined || computer === undefined) return void socket.destroy();
      this.#nameless.delete(socket);
      accept({ socket, computer, line, rest: chunk.subarray(end + 1) });
    };
    socket.on("data", greet);
  }
}
