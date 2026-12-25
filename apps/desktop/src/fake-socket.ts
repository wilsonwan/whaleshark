import {
  encodeMessage,
  MessageReader,
  preamble,
  protocolMajor,
  type Message,
} from "@whaleshark/protocol";
import type { CarrierEvents } from "./server-connection";

export class FakeSocket {
  readonly events: CarrierEvents;
  readonly received: Message[] = [];
  closed = false;
  readonly frames: { transfer: number; data: Uint8Array }[] = [];
  unsent = 0;
  #reader = new MessageReader({
    onData: (transfer, data) => this.frames.push({ transfer, data }),
  });

  constructor(events: CarrierEvents) {
    this.events = events;
  }

  write(bytes: Uint8Array) {
    this.#reader.push(bytes);
    for (let result = this.#reader.next(); result; result = this.#reader.next()) {
      if (result.kind !== "message") throw new Error(`The app broke the stream: ${result.kind}`);
      this.received.push(result.message);
      if (result.message.type === "hello") this.#reader.helloAccepted();
    }
  }

  requests() {
    return this.received.filter((message) => message.type === "request");
  }

  accept() {
    this.events.connected();
  }

  send(...messages: Message[]) {
    for (const message of messages) this.events.data(encodeMessage(message));
  }

  hello(protocol = protocolMajor, version = "2.0.0", features: string[] = [], now?: number) {
    this.accept();
    this.events.data(preamble);
    this.send({
      type: "hello",
      protocol,
      features,
      app: { name: "whaleshark-server", version },
      now,
    });
  }

  end() {
    if (this.closed) return;
    this.closed = true;
    this.events.closed();
  }
}
