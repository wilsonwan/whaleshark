import type { AdapterEvent, AdapterOpenOptions } from "./adapter.ts";
import { maxOpenItems } from "./codex-mapping.ts";
import { GivenSecrets, secretMark } from "./given-secrets.ts";

export class CodexOutput {
  #secret = new GivenSecrets();
  #tails = new Map<string, string>();
  #stderr = "";

  constructor(token: string) {
    this.#secret.add(0, token);
  }

  scrub(line: string) {
    const safe = this.#secret.scrub(line);
    if (!safe.includes("\\u")) return safe;
    const decoded = safe.replace(/\\{1,2}u00([0-9a-f]{2})/giu, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    return decoded === this.#secret.scrub(decoded) ? safe : secretMark;
  }

  #split(text: string) {
    const safe = this.scrub(text);
    const held = this.#secret.heldTail(safe);
    return held
      ? ([safe.slice(0, -held), structuredClone(safe.slice(-held))] as const)
      : ([safe, ""] as const);
  }

  stderr(line: string, write: AdapterOpenOptions["rawLog"]) {
    const [safe, tail] = this.#split(
      this.#stderr + line.slice("stderr: ".length).replace(/\r$/u, ""),
    );
    this.#stderr = tail;
    if (safe) write("stderr: " + safe);
  }

  report(event: AdapterEvent, send: AdapterOpenOptions["report"]) {
    if (event.type === "text-appended") {
      const [text, tail] = this.#split((this.#tails.get(event.key) ?? "") + event.text);
      this.#tails.delete(event.key);
      if (tail && this.#tails.size < maxOpenItems) this.#tails.set(event.key, tail);
      if (text) send({ ...event, text });
      return;
    }
    if (event.type === "item-changed" || event.type === "item-added") {
      const text = this.#tails.get(event.key);
      if (text && event.type === "item-changed" && event.keepOutput)
        send({ type: "text-appended", key: event.key, text });
      this.#tails.delete(event.key);
    }
    if (event.type === "turn-ended" || event.type === "exited") {
      for (const [key, text] of this.#tails) send({ type: "text-appended", key, text });
      this.#tails.clear();
    }
    send(event);
  }

  end(write: AdapterOpenOptions["rawLog"]) {
    if (this.#stderr) write("stderr: " + this.#stderr);
    this.#stderr = "";
    this.#tails.clear();
    this.#secret.forget(0);
  }
}
