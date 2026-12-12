import { randomUUID } from "node:crypto";
import { maxSessionQueue } from "@whaleshark/protocol";
import type { AdapterAttachment, ReportedTurnEnd } from "./adapter.ts";
import { CodexAnswerError, isFields, type Fields } from "./codex-rpc.ts";

interface Message {
  key: string;
  text: string;
  attachments: readonly AdapterAttachment[];
}

interface Steering {
  input(message: Message): Promise<Fields[]>;
  send(turn: string, clientUserMessageId: string, input: Fields[]): Promise<unknown>;
  taken(key: string): void;
  end(result: ReportedTurnEnd): void;
  failed(): void;
  log(): void;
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

  add(key: string, text: string, attachments: readonly AdapterAttachment[]): void {
    if (this.#stopped || this.#ending || this.#waiting.length + this.#sent.size >= maxSessionQueue)
      return;
    this.#waiting.push({ key, text, attachments });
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
    this.#waiting = [];
    this.#next();
  }

  #next(): void {
    if (this.#ending && (this.#stopped || !this.#writing)) {
      const end = this.#ending;
      this.#ending = undefined;
      if (!this.#stopped && this.#sent.size > 0) this.#sink.failed();
      else this.#sink.end(end);
      return;
    }
    const message = this.#waiting[0];
    if (this.#writing || this.#stopped || !message || !this.#turn) return;
    this.#writing = true;
    void this.#write(message, this.#turn).finally(() => {
      this.#writing = false;
      this.#next();
    });
  }

  async #write(message: Message, turn: string): Promise<void> {
    let input: Fields[];
    try {
      input = await this.#sink.input(message);
    } catch {
      this.#waiting.shift();
      this.#sink.log();
      return;
    }
    if (this.#waiting.shift() !== message) return;
    const id = randomUUID();
    this.#sent.set(id, message.key);
    try {
      const answer = await this.#sink.send(turn, id, input);
      if (!isFields(answer) || answer.turnId !== turn) this.#fail();
    } catch (error) {
      if (error instanceof CodexAnswerError && this.#sent.delete(id)) this.#sink.log();
      else this.#fail();
    }
  }

  #fail(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#ending = undefined;
    this.#sink.failed();
  }
}
