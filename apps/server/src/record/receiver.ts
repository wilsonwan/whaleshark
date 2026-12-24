import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  errorCode,
  serviceAddressSchema,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { z } from "zod";
import { CloudAccess } from "../dictation/cloud-access.ts";
import { readJsonFile, writeJsonFile } from "../dictation/json-file.ts";
import { MethodError } from "../method-error.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import { post, SendFailure, type Receiver } from "./otlp-post.ts";
import type { Record } from "./record.ts";
import { Sender } from "./sender.ts";

const slot = "record-receiver";
const savedSchema = z.object({ address: serviceAddressSchema });

interface ReceiverOptions {
  record: Record;
  dataDir: string;
  log: (line: string) => void;
  clock?: SessionClock;
}

/** The one place outside this computer that the record goes to, once a person has named it. */
export class RecordReceiver {
  readonly #record: Record;
  readonly #file: string;
  readonly #keys: CloudAccess;
  readonly #log: (line: string) => void;
  readonly #clock: SessionClock;
  #address: string | undefined;
  #sender: Sender | undefined;
  #problem: string | undefined;

  constructor({ record, dataDir, log, clock = systemSessionClock }: ReceiverOptions) {
    const folder = join(dataDir, slot);
    this.#record = record;
    this.#file = join(folder, "receiver.json");
    this.#keys = new CloudAccess(folder, "record receiver", log);
    this.#log = log;
    this.#clock = clock;
  }

  /** Goes on with the receiver that was saved. */
  start(): void {
    try {
      const saved = readJsonFile(this.#file);
      if (saved === undefined) return;
      this.#address = savedSchema.parse(saved).address;
    } catch {
      this.#log("Ignoring the receiver of the record: its file cannot be read");
      return;
    }
    void this.#connect();
  }

  state(): Result<"record.receiver"> {
    return {
      address: this.#address ?? null,
      keySet: this.#address !== undefined && this.#keys.readKey(slot) !== undefined,
      ...(this.#problem !== undefined && { problem: this.#problem }),
    };
  }

  async set({ address, key }: ParsedParams<"record.setReceiver">): Promise<void> {
    if (address !== this.#address || key === null) this.#keys.removeKey(slot);
    writeJsonFile(this.#file, { address });
    this.#address = address;
    if (key) this.#keys.setKey(slot, key);
    await this.#connect();
  }

  async remove(): Promise<void> {
    this.#sender?.close();
    this.#keys.removeKey(slot);
    rmSync(this.#file, { force: true });
    this.#address = undefined;
    await this.#connect();
  }

  async test({ address, key }: ParsedParams<"record.testReceiver">): Promise<void> {
    const receiver = {
      address,
      key:
        key === undefined && address === this.#address
          ? this.#keys.readKey(slot)
          : (key ?? undefined),
    };
    try {
      await Promise.all([
        post(receiver, "traces", '{"resourceSpans":[]}'),
        post(receiver, "logs", '{"resourceLogs":[]}'),
      ]);
    } catch (error) {
      if (error instanceof SendFailure) throw new MethodError(errorCode.failed, error.message);
      throw error;
    }
  }

  #connect(): Promise<void> {
    this.#sender?.close();
    this.#problem = undefined;
    const address = this.#address;
    if (address === undefined) {
      this.#sender = undefined;
      return this.#record.sendTo(undefined);
    }
    const receiver: Receiver = { address, key: this.#keys.readKey(slot) };
    const sender = this.#senderTo(receiver);
    this.#sender = sender;
    return this.#record.sendTo({
      take: (file, line) => sender.take(file, line),
      forget: () => {
        sender.forget();
        this.#problem = undefined;
      },
    });
  }

  #senderTo(receiver: Receiver): Sender {
    return new Sender(receiver, this.#clock, (problem) => {
      if (problem !== undefined && this.#problem === undefined)
        this.#log(`Cannot send the record to its receiver: ${problem}`);
      this.#problem = problem;
    });
  }
}
