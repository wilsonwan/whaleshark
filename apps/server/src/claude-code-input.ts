import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { imageMediaTypes, type ImageMediaType } from "@whaleshark/protocol";
import type { AdapterAttachment } from "./adapter.ts";

/**
 * The priority of a steered message: Claude Code takes a `next` message into the running turn at
 * its next step, without cancelling the work in progress.
 */
export const steerPriority = "next" as const;

export const attachedFilePrefix = "Attached file: ";

export type UserContent = SDKUserMessage["message"]["content"];

type Block =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: ImageMediaType; data: string } };

/** Text, then a line for each file, then a block for each image, in the order attached. A string when there is no image. */
export async function userContent(
  text: string,
  attachments: readonly AdapterAttachment[],
  read: (path: string) => Promise<Uint8Array>,
): Promise<UserContent> {
  const recording = attachments.find((attachment) => attachment.kind === "audio");
  if (recording) throw new Error(`Claude Code cannot take the recording ${recording.name}`);
  const lines = attachments.flatMap((attachment) =>
    attachment.kind === "file" ? [`${attachedFilePrefix}${attachment.path}`] : [],
  );
  const written = [text, ...lines].filter((part) => part !== "").join("\n");
  const images = attachments.filter((attachment) => attachment.kind === "image");
  if (images.length === 0) return written;
  const blocks: Block[] = [];
  if (written !== "") blocks.push({ type: "text", text: written });
  for (const image of images) {
    const mediaType = imageMediaTypes.find((type) => type === image.mediaType);
    if (mediaType === undefined) throw new Error(`The image ${image.name} has no media type`);
    const bytes = await read(image.path);
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
    blocks.push({ type: "image", source: { type: "base64", media_type: mediaType, data } });
  }
  return blocks;
}

/** A message is let go once the Agent SDK pulls it. */
export class UserMessages implements AsyncIterable<SDKUserMessage> {
  #pending: SDKUserMessage[] = [];
  #waiting: ((result: IteratorResult<SDKUserMessage, undefined>) => void) | undefined;
  #ended = false;

  get held(): number {
    return this.#pending.length;
  }

  push(message: SDKUserMessage): void {
    if (this.#ended) return;
    if (this.#waiting) {
      const waiting = this.#waiting;
      this.#waiting = undefined;
      waiting({ done: false, value: message });
    } else {
      this.#pending.push(message);
    }
  }

  end(): void {
    this.#ended = true;
    this.#pending = [];
    const waiting = this.#waiting;
    this.#waiting = undefined;
    waiting?.({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage, undefined> {
    return {
      next: () => {
        const message = this.#pending.shift();
        if (message) return Promise.resolve({ done: false, value: message });
        if (this.#ended) return Promise.resolve({ done: true, value: undefined });
        return new Promise((resolve) => (this.#waiting = resolve));
      },
      return: () => {
        this.end();
        return Promise.resolve({ done: true, value: undefined });
      },
    };
  }
}
