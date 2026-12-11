import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ImageMediaType } from "@whaleshark/protocol";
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

/**
 * A message's content: its text, then a line for each file, then a block for each image, in the
 * order attached. Without an image it is a string. `read` gives the bytes of a file by its path.
 */
export async function userContent(
  text: string,
  attachments: readonly AdapterAttachment[],
  read: (path: string) => Promise<Uint8Array>,
): Promise<UserContent> {
  const lines = attachments.flatMap((attachment) =>
    attachment.kind === "file" ? [`${attachedFilePrefix}${attachment.path}`] : [],
  );
  const written = [text, ...lines].filter((part) => part !== "").join("\n");
  const images = attachments.filter((attachment) => attachment.kind === "image");
  if (images.length === 0) return written;
  const blocks: Block[] = [];
  if (written !== "") blocks.push({ type: "text", text: written });
  for (const image of images) {
    const mediaType = image.mediaType;
    if (mediaType === null) throw new Error(`The image ${image.name} has no media type`);
    const data = Buffer.from(await read(image.path)).toString("base64");
    blocks.push({ type: "image", source: { type: "base64", media_type: mediaType, data } });
  }
  return blocks;
}

/**
 * The query's input: the messages written and not yet pulled by the Agent SDK. A message is let go
 * once pulled.
 */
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
