import { decodeStreamFrame, type StreamFrame } from "./forward-frames.ts";
import {
  decodeDataBody,
  FrameDecoder,
  frameHeaderLength,
  frameKind,
  maxFrameLength,
  maxFrameLengthBeforeHello,
} from "./frame.ts";
import { parseMessage, type Message } from "./messages.ts";

/** What a reader has next. */
export type ReadResult =
  /** A valid message of a known type, with unknown fields dropped. */
  | { kind: "message"; message: Message }
  /** The peer broke the rules of the stream or the envelope: send `bye` with `protocol_error`. */
  | { kind: "protocol_error"; problem: string }
  /** The stream does not start with the preamble: close without a `bye`. */
  | { kind: "no_preamble" }
  /** Nothing until more bytes arrive. */
  | undefined;

export interface ReaderOptions {
  onStream?(frame: StreamFrame): boolean;
  /**
   * Called inside `next`, once per data frame, in stream order with the messages. Without it, data
   * frames are skipped. A data frame that does not decode is a protocol error.
   */
  onData?(transfer: number, data: Uint8Array): void;
}

/**
 * Reads the messages one side of a connection receives. It skips frames of unknown kinds and
 * messages of unknown types, and validates every other message before returning it. Frames are
 * limited to 64 KiB until `helloAccepted` is called, and to 16 MiB after it. After a protocol
 * error it returns that error and reads nothing more.
 */
export class MessageReader {
  #decoder = new FrameDecoder(maxFrameLengthBeforeHello);
  #failure: ReadResult;
  #lastMessageBytes = 0;
  #options: ReaderOptions;

  constructor(options: ReaderOptions = {}) {
    this.#options = options;
  }

  /** Bytes received and not yet read, which is at most one incomplete frame after `next` returns undefined. */
  get bufferedBytes(): number {
    return this.#decoder.bufferedBytes;
  }

  /** Bytes received for the last message returned by next(), including length and kind. */
  get lastMessageBytes(): number {
    return this.#lastMessageBytes;
  }

  push(bytes: Uint8Array): void {
    if (!this.#failure) this.#decoder.push(bytes);
  }

  /** Raises the frame limit to 16 MiB, for frames whose length is read from now on. */
  helloAccepted(): void {
    this.#decoder.limit = maxFrameLength;
  }

  next(): ReadResult {
    if (this.#failure) return this.#failure;
    for (;;) {
      const result = this.#decoder.next();
      if (result === undefined) return undefined;
      if ("error" in result) {
        const { error } = result;
        if (error.kind === "stream_length")
          return this.#fail({ kind: "protocol_error", problem: "invalid stream frame length" });
        return this.#fail(
          error.kind === "no_preamble"
            ? { kind: "no_preamble" }
            : {
                kind: "protocol_error",
                problem:
                  error.length === 0
                    ? "a frame has a length of 0"
                    : `a frame of ${error.length} bytes is over the limit of ${error.limit} bytes`,
              },
        );
      }
      if (
        result.frame.kind === frameKind.streamControl ||
        result.frame.kind === frameKind.streamData
      ) {
        const frame = decodeStreamFrame(result.frame);
        if (!frame || !this.#options.onStream?.(frame))
          return this.#fail({ kind: "protocol_error", problem: "invalid stream frame" });
        continue;
      }
      if (result.frame.kind === frameKind.data && this.#options.onData) {
        const data = decodeDataBody(result.frame.body);
        if (!data)
          return this.#fail({ kind: "protocol_error", problem: "a data frame is invalid" });
        this.#options.onData(data.transfer, data.data);
        continue;
      }
      if (result.frame.kind !== frameKind.message) continue;
      const parsed = parseMessage(result.frame.body);
      if (parsed.kind === "unknown_type") continue;
      if (parsed.kind === "invalid")
        return this.#fail({ kind: "protocol_error", problem: parsed.problem });
      this.#lastMessageBytes = frameHeaderLength + 1 + result.frame.body.byteLength;
      return parsed;
    }
  }

  #fail(result: ReadResult): ReadResult {
    this.#failure = result;
    return result;
  }
}
