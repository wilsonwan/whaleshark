import type { Socket } from "node:net";
import {
  ClientConnection,
  type EventData,
  type EventName,
  type KnownEvent,
} from "@whaleshark/protocol";
import { connectClient } from "../test-support.ts";
import { until } from "./test-terminals.ts";

/** An event, with how many data bytes the client had received on every transfer before it. */
export interface SeenEvent {
  event: KnownEvent;
  dataBefore: number;
}

/** A transfer in `counted` only has its bytes counted, so that an endless print keeps nothing. */
export class TerminalClient {
  readonly client: ClientConnection;
  readonly socket: Socket;
  readonly events: SeenEvent[] = [];
  readonly counted = new Set<number>();
  #chunks = new Map<number, Buffer[]>();
  #received = new Map<number, number>();
  #dataBytes = 0;
  largestFrame = 0;

  private constructor(socket: Socket) {
    this.socket = socket;
    socket.on("error", () => {});
    this.client = new ClientConnection({
      app: { name: "terminal-test-client", version: "1.0.0" },
      write: (bytes) => {
        if (!socket.destroyed) socket.write(bytes);
      },
      close: () => socket.end(),
      onEvent: (event) => this.events.push({ event, dataBefore: this.#dataBytes }),
      onData: (transfer, data) => {
        this.#dataBytes += data.length;
        this.largestFrame = Math.max(this.largestFrame, data.length);
        this.#received.set(transfer, (this.#received.get(transfer) ?? 0) + data.length);
        if (this.counted.has(transfer)) return;
        const chunks = this.#chunks.get(transfer) ?? [];
        chunks.push(Buffer.from(data));
        this.#chunks.set(transfer, chunks);
      },
    });
    socket.on("data", (chunk: Buffer) => this.client.receive(chunk));
    socket.once("close", () => this.client.streamClosed());
  }

  static async connect(path: string, pages = true): Promise<TerminalClient> {
    const client = new TerminalClient(await connectClient(path));
    if (!pages)
      client.client.hello.features = client.client.hello.features.filter(
        (feature) => feature !== "terminal-open-page",
      );
    client.client.open();
    await client.client.ready;
    return client;
  }

  get dataBytes(): number {
    return this.#dataBytes;
  }

  received(transfer: number): number {
    return this.#received.get(transfer) ?? 0;
  }

  bytes(transfer: number): Buffer {
    return Buffer.concat(this.#chunks.get(transfer) ?? []);
  }

  text(transfer: number): string {
    return this.bytes(transfer).toString("utf8");
  }

  async waitForText(transfer: number, text: string, timeoutMs = 10_000): Promise<void> {
    await until(
      () => this.text(transfer).includes(text),
      `the text ${JSON.stringify(text)} on transfer ${transfer}`,
      timeoutMs,
    );
  }

  waitForEvent<N extends EventName>(
    name: N,
    match: (data: EventData<N>) => boolean = () => true,
    timeoutMs = 10_000,
  ): Promise<{ data: EventData<N>; dataBefore: number }> {
    return until(
      () => {
        for (const { event, dataBefore } of this.events) {
          if (event.name !== name) continue;
          const data = event.data as EventData<N>;
          if (match(data)) return { data, dataBefore };
        }
        return undefined;
      },
      `the event ${name}`,
      timeoutMs,
    );
  }

  close(): void {
    this.client.close();
    this.socket.destroy();
  }
}
