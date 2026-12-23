import type { Writable } from "node:stream";
import {
  decodeStreamFrame,
  encodeFrame,
  ForwardStreams,
  FrameDecoder,
  frameKind,
  isOpen,
  maxStreamDataBody,
  preamble,
  type ForwardRequest,
} from "@whaleshark/protocol";
import { z } from "zod";
import type { SessionClock } from "../timeline.ts";

/** The version of what follows. A computer names it in its first line, as `{"reach":1}`. */
export const reachVersion = 1;
export const maxFirstLineBytes = 1024;

/** How often a computer asks a quiet hub whether it is there, and how long it waits for that. */
export const askMs = 60_000;
export const answerMs = 15_000;
/** After how long without a word the hub takes a computer for gone. */
export const silentMs = 2.5 * askMs;

const messageSchema = z.discriminatedUnion("type", [
  /** From the hub: it takes the computer, and may open streams from now on. */
  z.strictObject({ type: z.literal("ready") }),
  /** From the hub, before it ends the line. */
  z.strictObject({ type: z.literal("closed"), reason: z.enum(["off", "version"]) }),
  /** From the computer. The hub answers with `here`. */
  z.strictObject({ type: z.literal("there") }),
  z.strictObject({ type: z.literal("here") }),
]);
export type ReachMessage = z.output<typeof messageSchema>;

export interface ReachPipeOptions {
  output: Writable;
  clock: SessionClock;
  /** Takes the streams that the hub opens. Without it, one that the other side opens ends the line. */
  onOpen?: (request: ForwardRequest) => void;
  onMessage: (message: ReachMessage) => void;
  /** Runs once, with what was wrong if the other side broke the rules. */
  ended: (problem?: string) => void;
}

/** One side of the line between a computer and its hub: streams, and a few words about the line. */
export class ReachPipe {
  readonly streams: ForwardStreams;
  heardAt: number;
  readonly #options: ReachPipeOptions;
  readonly #decoder = new FrameDecoder(1 + maxStreamDataBody);
  #isEnded = false;

  constructor(options: ReachPipeOptions) {
    const { output, clock, onOpen } = options;
    this.#options = options;
    this.heardAt = clock.now();
    this.streams = new ForwardStreams({
      write: (bytes) => this.#write(bytes),
      unsentBytes: () => output.writableLength,
      blocked: () => output.writableNeedDrain,
      schedule: (work) => setImmediate(work),
      cut: () => this.end("it read nothing"),
      ...(onOpen && { onOpen: (_, request) => onOpen(request) }),
    });
    output.on("drain", () => this.streams.drained());
    this.#write(preamble);
  }

  receive(bytes: Uint8Array): void {
    if (this.#isEnded || !bytes.length) return;
    this.heardAt = this.#options.clock.now();
    this.#decoder.push(bytes);
    for (;;) {
      const next = this.#decoder.next();
      if (!next) return;
      const problem =
        "error" in next ? "bytes that are no frame" : this.#take(next.frame.kind, next.frame.body);
      if (problem) this.end(problem);
      if (this.#isEnded) return;
    }
  }

  send(message: ReachMessage): void {
    this.#write(encodeFrame(frameKind.message, Buffer.from(JSON.stringify(message))));
  }

  end(problem?: string): void {
    if (this.#isEnded) return;
    this.#isEnded = true;
    this.streams.close();
    this.#options.ended(problem);
  }

  #take(kind: number, body: Uint8Array): string | undefined {
    if (kind === frameKind.message) {
      const message = readMessage(body);
      if (!message) return "a word that is not known";
      this.#options.onMessage(message);
      return undefined;
    }
    const frame = decodeStreamFrame({ kind, body });
    if (!frame) return "bytes that are no frame of a stream";
    if (isOpen(frame) || frame.type === "invalid_open") {
      if (!this.#options.onOpen) return "an opening, which only a hub may send";
      if (frame.type !== "open-ssh") return "an opening of something else than its SSH server";
    }
    this.streams.receive(frame);
    return undefined;
  }

  #write(bytes: Uint8Array): void {
    if (this.#isEnded) return;
    this.streams?.written(bytes.length);
    this.#options.output.write(bytes, () => {
      if (!this.#isEnded) this.streams.drained();
    });
  }
}

function readMessage(body: Uint8Array): ReachMessage | undefined {
  try {
    return messageSchema.safeParse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)),
    ).data;
  } catch {
    return undefined;
  }
}
