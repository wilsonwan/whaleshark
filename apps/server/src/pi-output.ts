import { fields } from "./pi-rpc.ts";
import type { AdapterEvent, AdapterOpenOptions } from "./adapter.ts";
import { GivenSecrets, secretMark } from "./given-secrets.ts";

function copyTail(text: string, length: number) {
  return Buffer.from(text.slice(-length), "ascii").toString("ascii");
}

export class PiOutput {
  #stderr = "";
  #secret = new GivenSecrets();
  #tails = new Map<string, string>();
  #send: AdapterOpenOptions["report"];

  constructor(token: string, send: AdapterOpenOptions["report"]) {
    this.#secret.add(0, token);
    this.#send = send;
  }

  scrub(text: string) {
    const safe = this.#secret.scrub(text);
    if (!safe.includes("\\u")) return safe;
    const decoded = safe.replace(/\\u00([0-9a-f]{2})/giu, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    return decoded === this.#secret.scrub(decoded) ? safe : secretMark;
  }

  stderr(line: string) {
    const previous = this.#stderr;
    const text = this.scrub(previous + line.replace(/\r$/u, ""));
    const held = this.#secret.heldTail(text);
    this.#stderr = held ? copyTail(text, held) : "";
    const safe = text.slice(0, text.length - held);
    if (previous && safe.startsWith(previous)) return [previous, safe.slice(previous.length)];
    return [safe];
  }

  endStderr() {
    const last = this.#stderr;
    this.#stderr = "";
    return last;
  }

  record(value: unknown) {
    const json = JSON.stringify(value);
    const safe = this.#secret.scrub(json);
    const record: unknown = safe === json ? value : JSON.parse(safe);
    const partial =
      fields(record) &&
      (record.type === "message_update" || record.type === "tool_execution_update");
    return { record, line: partial ? JSON.stringify({ type: record.type }) : safe };
  }

  #piece(key: string, piece: string) {
    const text = this.#secret.scrub((this.#tails.get(key) ?? "") + piece);
    const held = this.#secret.heldTail(text);
    this.#tails.delete(key);
    if (!held) return text;
    const safe = text.slice(0, -held);
    if (this.#tails.size >= 2000) return safe + secretMark;
    this.#tails.set(key, copyTail(text, held));
    return safe;
  }

  report(event: AdapterEvent) {
    if (event.type === "text-appended") {
      const text = this.#piece(event.key, event.text);
      if (text) this.#send({ ...event, text });
      return;
    }
    if (event.type === "item-added" || event.type === "item-changed") {
      this.#tails.delete(event.key);
      const { content } = event;
      if (content.streaming && typeof content.text === "string") {
        this.#send({
          ...event,
          content: { ...content, text: this.#piece(event.key, content.text) },
        });
        return;
      }
    }
    if (event.type === "turn-ended" || event.type === "exited") {
      for (const [key, text] of this.#tails) this.#send({ type: "text-appended", key, text });
      this.#tails.clear();
    }
    if (event.type === "exited") this.#secret.forget(0);
    this.#send(event);
  }
}
