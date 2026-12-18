import type { AdapterEvent, AdapterOpenOptions } from "./adapter.ts";
import { maxOpenItems } from "./codex-mapping.ts";
import { isFields } from "./codex-rpc.ts";
import { GivenSecrets, secretMark } from "./given-secrets.ts";
import { copyText, maxContentBytes } from "./item-size.ts";

type Item = Extract<AdapterEvent, { type: "item-added" | "item-changed" }>;
type Send = AdapterOpenOptions["report"];

interface Tail {
  prefix: string;
  escape: string;
  inherited?: number;
}

function decode(text: string) {
  return text.replace(/\\{1,2}u00([0-9a-f]{2})/giu, (raw: string, hex: string) => {
    const character = String.fromCharCode(parseInt(hex, 16));
    return /[A-Za-z0-9_-]/u.test(character) ? character : raw;
  });
}

function withText(event: Item, text: string): Item {
  const { content } = event;
  return {
    ...event,
    content: isFields(content.tool)
      ? { ...content, tool: { ...content.tool, output: text } }
      : { ...content, text },
  };
}

export class CodexOutput {
  #secret = new GivenSecrets();
  #token: string;
  #tails = new Map<string, Tail>();
  #stderr?: Tail;
  #boundary?: Tail;
  #waiting: { event: Item; safe: string }[] = [];

  constructor(token: string) {
    this.#token = token;
    this.#secret.add(0, token);
  }

  childText(value: string) {
    let safe = this.scrub(value);
    const held = this.#secret.heldTail(safe);
    if (held >= 8) safe = safe.slice(0, -held) + secretMark;
    for (let at = 1; at <= this.#token.length - 8; at++) {
      const rest = this.#token.slice(at);
      if (safe.startsWith(rest)) return secretMark + safe.slice(rest.length);
    }
    return safe;
  }

  scrub(line: string) {
    const safe = this.#secret.scrub(line);
    if (!safe.includes("\\u")) return safe;
    const decoded = decode(safe);
    return decoded === this.#secret.scrub(decoded) ? safe : secretMark;
  }

  #split(piece: string, previous?: Tail) {
    const raw = (previous?.escape ?? "") + piece;
    const escape = structuredClone(/\\{1,2}(?:u(?:0(?:0[0-9a-f]?)?)?)?$/iu.exec(raw)?.[0] ?? "");
    const body = raw.slice(0, raw.length - escape.length);
    const decoded = body.includes("\\u") ? decode(body) : body;
    const prefix = previous?.prefix ?? "";
    const combined = prefix + decoded;
    const safe = this.#secret.scrub(combined);
    const held = this.#secret.heldTail(safe);
    const tail =
      held || escape ? { prefix: held ? copyText(safe.slice(-held)) : "", escape } : undefined;
    const text = held ? safe.slice(0, -held) : safe === combined ? prefix + body : safe;
    return { text, tail, matched: safe !== combined };
  }

  stderr(line: string, write: AdapterOpenOptions["rawLog"]) {
    const { text, tail } = this.#split(
      line.slice("stderr: ".length).replace(/\r$/u, ""),
      this.#stderr,
    );
    this.#stderr = tail;
    if (text) write("stderr: " + text);
  }

  #flush(send: Send, redact = false) {
    for (const { event, safe } of this.#waiting)
      send(redact ? withText(event, safe + secretMark) : event);
    this.#waiting = [];
    this.#boundary = undefined;
  }

  #hold(event: Item, safe: string, send: Send) {
    const tool = event.content.tool;
    if (isFields(tool) && tool.kind === "command") {
      send({ ...withText(event, safe), outputPending: true });
      this.#waiting.push({
        event: { type: "item-changed", key: event.key, content: event.content },
        safe,
      });
    } else if (
      (event.content.kind === "agent" || event.content.kind === "thinking") &&
      typeof event.content.text === "string" &&
      safe.length > maxContentBytes &&
      event.content.text.startsWith(safe)
    ) {
      const text = copyText(event.content.text.slice(safe.length));
      send({ ...event, content: { ...event.content, streaming: true, text: safe } });
      this.#waiting.push({
        event: {
          type: "item-changed",
          key: event.key,
          content: { ...event.content, text },
          appendText: true,
        },
        safe: "",
      });
    } else this.#waiting.push({ event, safe });
  }

  #complete(event: Item, value: string, send: Send) {
    if (this.#boundary && !this.#boundary.escape && value.length > maxContentBytes) {
      const start = value.slice(0, this.#token.length);
      if (!start.includes("\\") && !this.#secret.contains(this.#boundary.prefix + start))
        this.#flush(send);
    }
    const previous = this.#boundary;
    const { text, tail, matched } = this.#split(value, previous);
    if (
      previous &&
      !text &&
      tail &&
      (tail.prefix.length > previous.prefix.length || tail.escape.length > previous.escape.length)
    ) {
      this.#hold(event, "", send);
      this.#boundary = tail;
      return;
    }
    const crossed =
      !!previous && matched && (!text.startsWith(previous.prefix) || !!previous.escape);
    this.#flush(send, crossed);
    const visible = crossed ? text : text.slice(previous?.prefix.length ?? 0);
    const final = matched
      ? withText(event, visible + (tail?.prefix ?? "") + (tail?.escape ?? ""))
      : event;
    if (!tail) return send(final);
    this.#boundary = tail;
    this.#hold(final, visible, send);
  }

  report(event: AdapterEvent, send: Send) {
    if (event.type === "text-appended") {
      const previous = this.#tails.get(event.key);
      const boundary = previous ? undefined : this.#boundary;
      const inherited = previous?.inherited ?? boundary?.prefix.length ?? 0;
      const { text, tail, matched } = this.#split(event.text, previous ?? boundary);
      this.#tails.delete(event.key);
      if (tail && this.#tails.size < maxOpenItems)
        this.#tails.set(event.key, { ...tail, inherited: text ? 0 : inherited });
      const visible = matched && text.startsWith(secretMark) ? text : text.slice(inherited);
      if (visible) send({ ...event, text: visible });
      return;
    }
    if (event.type === "item-changed" || event.type === "item-added") {
      const held = this.#tails.get(event.key);
      this.#tails.delete(event.key);
      if (held && event.type === "item-changed" && event.keepOutput)
        send({
          type: "text-appended",
          key: event.key,
          text: held.prefix.slice(held.inherited) + held.escape,
        });
      const { content } = event;
      const value = isFields(content.tool) ? content.tool.output : content.text;
      if (typeof value === "string" && value && !content.streaming && content.status !== "running")
        return this.#complete(event, value, send);
    }
    if (event.type === "item-added") {
      for (const pending of this.#waiting) {
        const item = pending.event;
        if (item.type !== "item-added" || item.content.kind !== "agent") continue;
        send({ ...item, content: { ...item.content, streaming: true, text: pending.safe } });
        pending.event = { type: "item-changed", key: item.key, content: item.content };
      }
    }
    if (event.type === "turn-ended" || event.type === "exited") {
      this.#flush(send);
      for (const [key, tail] of this.#tails)
        send({ type: "text-appended", key, text: tail.prefix.slice(tail.inherited) + tail.escape });
      this.#tails.clear();
    }
    send(event);
  }

  end(write: AdapterOpenOptions["rawLog"], send: Send) {
    for (const { event } of this.#waiting) {
      if (event.type === "item-changed" && event.appendText) send(withText(event, ""));
    }
    if (this.#stderr) write("stderr: " + this.#stderr.prefix + this.#stderr.escape);
    this.#stderr = undefined;
    this.#tails.clear();
    this.#waiting = [];
    this.#boundary = undefined;
    this.#token = "";
    this.#secret.forget(0);
  }
}
