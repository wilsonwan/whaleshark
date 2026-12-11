import { FrameDecoder, frameKind, maxFrameLength, maxFrameLengthBeforeHello } from "./frame.ts";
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

/**
 * Reads the messages one side of a connection receives. It skips frames of unknown kinds and
 * messages of unknown types, and validates every other message before returning it. Frames are
 * limited to 64 KiB until `helloAccepted` is called, and to 16 MiB after it. After a protocol
 * error it returns that error and reads nothing more.
 */
export class MessageReader {
  #decoder = new FrameDecoder(maxFrameLengthBeforeHello);
  #failure: ReadResult;

  /** Bytes received and not yet read, which is at most one incomplete frame after `next` returns undefined. */
  get bufferedBytes(): number {
    return this.#decoder.bufferedBytes;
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
      if (result.frame.kind !== frameKind.message) continue;
      const parsed = parseMessage(result.frame.body);
      if (parsed.kind === "unknown_type") continue;
      if (parsed.kind === "invalid")
        return this.#fail({ kind: "protocol_error", problem: parsed.problem });
      return parsed;
    }
  }

  #fail(result: ReadResult): ReadResult {
    this.#failure = result;
    return result;
  }
}
