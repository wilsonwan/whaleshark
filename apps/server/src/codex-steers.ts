import { randomUUID } from "node:crypto";
import { maxSessionQueue } from "@whaleshark/protocol";
import type { AdapterAttachment, ReportedTurnEnd } from "./adapter.ts";
import { CodexAnswerError, isFields, type Fields } from "./codex-rpc.ts";

interface Message {
  key: string;
  context: string;
  text: string;
  attachments: readonly AdapterAttachment[];
}

interface Steering {
  validateSkills(text: string): Promise<void>;
  input(message: Message): Promise<Fields[]>;
  send(
    turn: string,
    clientUserMessageId: string,
    input: Fields[],
    beforeWrite: () => void,
  ): Promise<unknown>;
  pending(key: string, pending: boolean): void;
  taken(key: string): void;
  end(result: ReportedTurnEnd): void;
  failed(): void;
  refused(key: string, error: unknown): void;
}

export class CodexSteers {
  #sink: Steering;
  #turn: string | undefined;
  #waiting: Message[] = [];
  #sent = new Map<string, string>();
  #writing = false;
  #stopped = false;
  #ending: ReportedTurnEnd | undefined;

  constructor(sink: Steering) {
    this.#sink = sink;
  }

  add(key: string, text: string, attachments: readonly AdapterAttachment[], context = ""): void {
    if (this.#stopped || this.#ending || this.#waiting.length + this.#sent.size >= maxSessionQueue)
      return;
    this.#waiting.push({ key, text, attachments, context });
    this.#next();
  }

  start(id: string): void {
    this.#turn = id;
    this.#next();
  }

  receipt(id: string): void {
    const key = this.#sent.get(id);
    if (key === undefined) return;
    this.#sent.delete(id);
    this.#sink.taken(key);
  }

  stop(): void {
    this.#stopped = true;
    this.#waiting = [];
    this.#next();
  }

  end(result: ReportedTurnEnd): void {
    this.#ending = result;
    this.#next();
  }

  #next(): void {
    if (this.#ending && (this.#stopped || (!this.#writing && !this.#waiting.length))) {
      const end = this.#ending;
      this.#ending = undefined;
      if (!this.#stopped && this.#sent.size > 0) this.#sink.failed();
      else if (this.#writing) queueMicrotask(() => queueMicrotask(() => this.#sink.end(end)));
      else this.#sink.end(end);
      return;
    }
    const message = this.#waiting[0];
    if (this.#writing || this.#stopped || !message || (!this.#turn && !this.#ending)) return;
    this.#writing = true;
    void this.#write(message, this.#turn).finally(() => {
      this.#writing = false;
      this.#next();
    });
  }

  async #write(message: Message, turn: string | undefined): Promise<void> {
    let input: Fields[] | undefined;
    try {
      await this.#sink.validateSkills(message.text);
      if (!this.#ending && !this.#stopped) input = await this.#sink.input(message);
    } catch (error) {
      this.#waiting.shift();
      if (!this.#stopped) this.#sink.refused(message.key, error);
      return;
    }
    if (this.#waiting.shift() !== message || this.#ending || !turn || !input) return;
    const id = randomUUID();
    this.#sent.set(id, message.key);
    try {
      const answer = await this.#sink.send(turn, id, input, () =>
        this.#sink.pending(message.key, true),
      );
      if (!isFields(answer) || answer.turnId !== turn) this.#fail();
    } catch (error) {
      if (error instanceof CodexAnswerError && this.#sent.delete(id)) {
        this.#sink.pending(message.key, false);
        this.#sink.refused(message.key, error);
      } else this.#fail();
    }
  }

  #fail(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#ending = undefined;
    this.#sink.failed();
  }
}
