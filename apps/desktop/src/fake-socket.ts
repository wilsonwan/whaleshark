import {
  encodeMessage,
  MessageReader,
  preamble,
  protocolMajor,
  type Message,
} from "@whaleshark/protocol";
import type { CarrierEvents } from "./server-connection";

/** One attempt the connection made, driven by the test as the server would drive a socket. */
export class FakeSocket {
  readonly events: CarrierEvents;
  readonly openedAt = Date.now();
  readonly received: Message[] = [];
  closed = false;
  #reader = new MessageReader();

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

  /** Accepts the connection. */
  accept() {
    this.events.connected();
  }

  send(...messages: Message[]) {
    for (const message of messages) this.events.data(encodeMessage(message));
  }

  /** Accepts, and sends the preamble and a hello. */
  hello(protocol = protocolMajor, version = "2.0.0") {
    this.accept();
    this.events.data(preamble);
    this.send({
      type: "hello",
      protocol,
      features: [],
      app: { name: "whaleshark-server", version },
    });
  }

  /** The server ends the connection. */
  end() {
    if (this.closed) return;
    this.closed = true;
    this.events.closed();
  }
}
