import { randomUUID } from "node:crypto";
import { RequestError } from "@agentclientprotocol/sdk";
import { maxSessionQueue } from "@whaleshark/protocol";
import type { AdapterAttachment, AdapterEvent } from "./adapter.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { acpInput } from "./acp-input.ts";
import { PromptTooLarge, TooManyRequests, type AcpLink } from "./acp-stream.ts";
import type { Fields } from "./acp-updates.ts";
import type { SessionClock } from "./timeline.ts";

type Delivery = { key: string; received: boolean; answered: boolean };

export class AcpSteering {
  readonly #sent = new Map<string, Delivery>();
  readonly #report: (event: AdapterEvent) => void;
  readonly #hook: NonNullable<AcpHooks["steer"]>;
  #preparing = Promise.resolve();
  #waiting = 0;
  #settled?: () => void;
  #ended = false;

  constructor(hook: NonNullable<AcpHooks["steer"]>, report: (event: AdapterEvent) => void) {
    this.#hook = hook;
    this.#report = report;
  }

  send(
    key: string,
    text: string,
    attachments: readonly AdapterAttachment[],
    hooks: AcpHooks,
    prompt: { image: boolean; audio?: boolean },
    sessionId: string,
    link: AcpLink,
    accepting: () => boolean,
  ) {
    if (this.#ended || this.#waiting + this.#sent.size >= maxSessionQueue || link.full) return;
    this.#waiting++;
    this.#preparing = this.#preparing
      .then(async () => {
        if (!accepting() || link.full) return;
        const token = randomUUID();
        const params = await acpInput(
          hooks,
          prompt,
          sessionId,
          () => link.nextId,
          text,
          attachments,
          this.#hook.metadata(token),
        );
        if (!accepting() || link.full || this.#ended) return;
        const delivery = { key, received: false, answered: false };
        this.#sent.set(token, delivery);
        this.#report({ type: "message-pending", key, pending: true });
        void link.request("session/prompt", params).then(
          () => {
            if (this.#ended) return;
            delivery.answered = true;
            if (delivery.received) this.#done(token);
          },
          (error: unknown) => {
            if (this.#ended) return;
            if (
              error instanceof PromptTooLarge ||
              error instanceof TooManyRequests ||
              (error instanceof RequestError && (error.code === -32602 || error.code === -32601))
            ) {
              if (!delivery.received)
                this.#report({ type: "message-pending", key, pending: false });
              this.#done(token);
            }
          },
        );
      })
      .catch(() => {})
      .finally(() => {
        this.#waiting--;
      });
  }

  receive(update: Fields) {
    if (this.#ended) return;
    const token = this.#hook.receipt(update);
    if (!token) return;
    const delivery = this.#sent.get(token);
    if (!delivery || delivery.received) return;
    delivery.received = true;
    this.#report({ type: "message-taken", key: delivery.key });
    if (delivery.answered) this.#done(token);
  }

  #done(token: string) {
    this.#sent.delete(token);
    if (!this.#sent.size) this.#settled?.();
  }

  close() {
    this.#ended = true;
    this.#settled?.();
    this.#sent.clear();
  }

  finish(clock: SessionClock, limit: number, done: () => void, failed: () => void) {
    if (!this.#sent.size) return done();
    const timer = clock.setTimeout(failed, limit);
    this.#settled = () => {
      clock.clearTimeout(timer);
      if (!this.#ended) done();
    };
  }
}
