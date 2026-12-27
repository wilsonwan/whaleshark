import { messageKeysFeature } from "@whaleshark/protocol";
import type { Delivery, SessionSource } from "./data";
import { hasFeature } from "./ready";

/** Browsers offer `randomUUID` only on a page from HTTPS or this computer. */
export function newKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

export class ReviewReply {
  pending?: { content: string; key: string };
  #save: () => void;

  constructor(save: () => void) {
    this.#save = save;
  }

  async send(
    source: SessionSource,
    session: string,
    text: string,
    delivery: Delivery,
    pictures?: string[],
    content = text,
  ) {
    const connection = source.getConnection();
    if (connection.source !== "server" || !hasFeature(connection, messageKeysFeature)) {
      this.pending = undefined;
      this.#save();
      return pictures
        ? source.send(session, text, delivery, pictures)
        : source.send(session, text, delivery);
    }
    if (this.pending?.content !== content) this.pending = { content, key: newKey() };
    this.#save();
    const outcome = await source.send(
      session,
      text,
      delivery,
      pictures,
      undefined,
      this.pending.key,
    );
    if (outcome.ok) this.pending = undefined;
    return outcome;
  }
}
