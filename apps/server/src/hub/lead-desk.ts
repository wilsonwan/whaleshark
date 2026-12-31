import { join } from "node:path";
import { pipeline } from "node:stream";
import { serverIdSchema, type ForwardRequest } from "@whaleshark/protocol";
import { z } from "zod";
import type { SessionClock } from "../timeline.ts";
import { openLead } from "./lead-stream.ts";
import { LineReader } from "./mcp-requests.ts";
import { MemberDoor, type MemberDoors, type Caller } from "./member-door.ts";
import { leadSocketName, maxLeads } from "./program.ts";

export const maxLeadLineBytes = 256;
export const leadLineMs = 10_000;

const askSchema = z.strictObject({ lead: serverIdSchema });
const answerSchema = z.object({ lead: z.string().regex(/^[a-z_]{1,32}$/) });

/** What a computer asks first, before it speaks SSH with the other one. */
export const leadLine = (computer: string) => `${JSON.stringify({ lead: computer })}\n`;

/** `ok`, or why the hub does not lead there. Undefined for a line that is no answer. */
export function readLeadAnswer(line: Uint8Array): string | undefined {
  return parsed(line, answerSchema)?.lead;
}

function parsed<T>(line: Uint8Array, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.safeParse(JSON.parse(Buffer.from(line).toString("utf8"))).data;
  } catch {
    return undefined;
  }
}

export interface LeadDeskOptions {
  doors?: MemberDoors | undefined;
  dataDir: string;
  clock: SessionClock;
  log: (line: string) => void;
  computerOf: (line: string) => string | undefined;
  /** Leads a stream to the SSH server of a computer that joined. */
  connect: (computer: string, request: ForwardRequest) => void;
}

/**
 * Where the hub leads a computer that joined to another one that it reaches already for the
 * person's devices. The two speak SSH through it, so it sees nothing of what they say.
 */
export class LeadDesk {
  readonly #options: LeadDeskOptions;
  readonly #door: MemberDoor;
  readonly #open = new Map<string, Set<AbortController>>();

  constructor(options: LeadDeskOptions) {
    this.#options = options;
    this.#door = new MemberDoor({
      doors: options.doors,
      path: join(options.dataDir, leadSocketName),
      clock: options.clock,
      log: options.log,
      computerOf: options.computerOf,
      offers: "The ways between computers",
      accept: (caller) => this.#accept(caller),
    });
  }

  open(isOpen: boolean): Promise<void> {
    if (!isOpen) for (const computer of this.#open.keys()) this.remove(computer);
    return this.#door.open(isOpen);
  }

  /** Ends every way of a computer that was removed. */
  remove(computer: string): void {
    for (const way of this.#open.get(computer) ?? []) way.abort();
  }

  #accept({ socket, computer, rest }: Caller): void {
    const { clock, connect } = this.#options;
    const ways = this.#open.get(computer) ?? new Set();
    if (ways.size >= maxLeads) return void socket.destroy();
    this.#open.set(computer, ways);
    const way = new AbortController();
    ways.add(way);
    way.signal.addEventListener("abort", () => socket.destroy(), { once: true });
    const late = clock.setTimeout(() => way.abort(), leadLineMs);
    socket.once("close", () => {
      clock.clearTimeout(late);
      ways.delete(way);
      if (!ways.size) this.#open.delete(computer);
      way.abort();
    });
    const reader = new LineReader(maxLeadLineBytes);
    const receive = (chunk: Buffer) => {
      const end = chunk.indexOf(0x0a);
      const lines = reader.push(end < 0 ? chunk : chunk.subarray(0, end + 1));
      if (!lines) return way.abort();
      if (!lines[0]) return;
      socket.off("data", receive);
      socket.pause();
      clock.clearTimeout(late);
      const target = parsed(lines[0], askSchema)?.lead;
      if (target === undefined || target === computer) return way.abort();
      const more = chunk.subarray(end + 1);
      void openLead((request) => connect(target, request), way.signal).then((led) => {
        if (way.signal.aborted) return;
        if (typeof led === "string") return void socket.end(`${JSON.stringify({ lead: led })}\n`);
        socket.write(`${JSON.stringify({ lead: "ok" })}\n`);
        if (more.length) led.write(more);
        const ended = () => way.abort();
        pipeline(socket, led, ended);
        pipeline(led, socket, ended);
      });
    };
    socket.on("data", receive);
    if (rest.length) receive(rest);
  }
}
