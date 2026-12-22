import { connect, type Socket } from "node:net";

const callMs = 5_000;
const maxMessageBytes = 1024 * 1024;

/** The message types, flags and header fields of the D-Bus specification. */
const messageType = { call: 1, reply: 2, error: 3 } as const;
const noAutoStart = 0x2;
const headerField = {
  path: 1,
  interface: 2,
  member: 3,
  replySerial: 5,
  destination: 6,
  signature: 8,
} as const;

export type BusValue = string | number;

export interface BusCall {
  destination: string;
  path: string;
  interface: string;
  member: string;
  /** A string goes out as a D-Bus string and a number as an unsigned 32-bit integer. */
  args?: readonly BusValue[];
}

export class BusError extends Error {}

class Writer {
  #parts: Buffer[] = [];
  length = 0;

  align(size: number): void {
    const missing = -this.length & (size - 1);
    if (missing) this.bytes(Buffer.alloc(missing));
  }

  bytes(part: Buffer): void {
    this.#parts.push(part);
    this.length += part.length;
  }

  byte(value: number): void {
    this.bytes(Buffer.from([value]));
  }

  uint32(value: number): void {
    this.align(4);
    const part = Buffer.alloc(4);
    part.writeUInt32LE(value);
    this.bytes(part);
  }

  string(value: string): void {
    this.uint32(Buffer.byteLength(value));
    this.bytes(Buffer.from(`${value}\0`));
  }

  signature(value: string): void {
    this.byte(value.length);
    this.bytes(Buffer.from(`${value}\0`));
  }

  done(): Buffer {
    return Buffer.concat(this.#parts);
  }
}

class Reader {
  #bytes: Buffer;
  at: number;

  constructor(bytes: Buffer, at = 0) {
    this.#bytes = bytes;
    this.at = at;
  }

  align(size: number): void {
    this.at += -this.at & (size - 1);
  }

  uint32(): number {
    this.align(4);
    const value = this.#bytes.readUInt32LE(this.at);
    this.at += 4;
    return value;
  }

  string(): string {
    return this.#text(this.uint32());
  }

  signature(): string {
    return this.#text(this.#bytes.readUInt8(this.at++));
  }

  value(type: string | undefined): BusValue {
    if (type === "u") return this.uint32();
    if (type === "s" || type === "o") return this.string();
    if (type === "g") return this.signature();
    throw new BusError(`The message bus sent a value of the type ${type ?? "none"}`);
  }

  #text(length: number): string {
    const end = this.at + length;
    if (end >= this.#bytes.length) throw new BusError("The message bus sent a cut message");
    const text = this.#bytes.toString("utf8", this.at, end);
    this.at = end + 1;
    return text;
  }
}

export function encodeCall(serial: number, call: BusCall): Buffer {
  const args = call.args ?? [];
  const body = new Writer();
  for (const arg of args) {
    if (typeof arg === "number") body.uint32(arg);
    else body.string(arg);
  }
  const fields = new Writer();
  const field = (code: number, type: string, value: string) => {
    fields.align(8);
    fields.byte(code);
    fields.signature(type);
    if (type === "g") fields.signature(value);
    else fields.string(value);
  };
  field(headerField.path, "o", call.path);
  field(headerField.interface, "s", call.interface);
  field(headerField.member, "s", call.member);
  field(headerField.destination, "s", call.destination);
  if (args.length)
    field(
      headerField.signature,
      "g",
      args.map((arg) => (typeof arg === "number" ? "u" : "s")).join(""),
    );
  const message = new Writer();
  message.bytes(Buffer.from(["l".charCodeAt(0), messageType.call, noAutoStart, 1]));
  message.uint32(body.length);
  message.uint32(serial);
  message.uint32(fields.length);
  message.bytes(fields.done());
  message.align(8);
  message.bytes(body.done());
  return message.done();
}

export interface BusReply {
  replyTo: number;
  failed: boolean;
  /** The first value of the message, when it has one. */
  value: BusValue | undefined;
}

/**
 * Takes the first message off `bytes`: how long it is, and the reply it holds unless it is a
 * signal or a call. Undefined while the message is not whole.
 */
export function decodeMessage(
  bytes: Buffer,
): { length: number; reply: BusReply | undefined } | undefined {
  if (bytes.length < 16) return undefined;
  if (bytes[0] !== "l".charCodeAt(0))
    throw new BusError("The message bus sent a message in another byte order");
  const bodyLength = bytes.readUInt32LE(4);
  const bodyAt = 16 + ((bytes.readUInt32LE(12) + 7) & ~7);
  const length = bodyAt + bodyLength;
  if (length > maxMessageBytes) throw new BusError("The message bus sent too long a message");
  if (bytes.length < length) return undefined;
  const type = bytes[1];
  if (type !== messageType.reply && type !== messageType.error) return { length, reply: undefined };
  const message = bytes.subarray(0, length);
  const header = new Reader(message, 16);
  const headerEnd = 16 + bytes.readUInt32LE(12);
  let replyTo: BusValue | undefined;
  let signature: BusValue = "";
  while (header.at < headerEnd) {
    header.align(8);
    const code = message.readUInt8(header.at++);
    const value = header.value(header.signature());
    if (code === headerField.replySerial) replyTo = value;
    if (code === headerField.signature) signature = value;
  }
  if (typeof replyTo !== "number") throw new BusError("The message bus sent a reply to nothing");
  const first = String(signature)[0];
  const readable = first === "s" || first === "u";
  const value = readable ? new Reader(message, bodyAt).value(first) : undefined;
  return { length, reply: { replyTo, failed: type === messageType.error, value } };
}

/** The socket of the first Unix address in `DBUS_SESSION_BUS_ADDRESS`, as Node connects to it. */
export function busSocketPath(addresses: string): string | undefined {
  for (const address of addresses.split(";")) {
    if (!address.startsWith("unix:")) continue;
    for (const pair of address.slice("unix:".length).split(",")) {
      const [key, value = ""] = pair.split("=", 2);
      try {
        if (key === "path") return decodeURIComponent(value);
        if (key === "abstract") return `\0${decodeURIComponent(value)}`;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * A connection to a D-Bus message bus. A service that ties something to its caller, such as a
 * request that the computer stays awake, drops it when this connection closes.
 */
export class MessageBus {
  #socket: Socket;
  #received = Buffer.alloc(0);
  #signedIn: (() => void) | undefined;
  #waiting = new Map<number, (reply: BusReply | BusError) => void>();
  #serial = 0;
  #failure: BusError | undefined;

  private constructor(path: string) {
    this.#socket = connect(path);
    this.#socket.on("data", (chunk: Buffer) => this.#receive(chunk));
    this.#socket.on("error", (error) => this.#end(new BusError(error.message)));
    this.#socket.on("close", () => this.#end(new BusError("The message bus closed")));
  }

  /** Rejects with a `BusError` when the bus cannot be reached or lets this user not in. */
  static async open(path: string, uid: number): Promise<MessageBus> {
    const bus = new MessageBus(path);
    try {
      await bus.#signIn(uid);
      await bus.call({ ...busService, member: "Hello" });
      return bus;
    } catch (error) {
      bus.close();
      throw error;
    }
  }

  get closed(): boolean {
    return this.#failure !== undefined;
  }

  /**
   * Gives the first value of the reply. A service that does not run is not started. Rejects with a
   * `BusError` when the call fails, or when no reply comes in 5 seconds.
   */
  async call(call: BusCall): Promise<BusValue | undefined> {
    const serial = ++this.#serial;
    const reply = await this.#wait<BusReply>((resolve, reject) => {
      this.#waiting.set(serial, (answer) =>
        answer instanceof BusError ? reject(answer) : resolve(answer),
      );
      this.#socket.write(encodeCall(serial, call));
    }).finally(() => this.#waiting.delete(serial));
    if (reply.failed) throw new BusError(String(reply.value ?? "The call failed"));
    return reply.value;
  }

  /** The connection that owns a name now, or undefined while none does. */
  async owner(name: string): Promise<string | undefined> {
    try {
      return String(await this.call({ ...busService, member: "GetNameOwner", args: [name] }));
    } catch (error) {
      if (this.closed) throw error;
      return undefined;
    }
  }

  close(): void {
    this.#end(new BusError("The connection to the message bus was closed"));
  }

  #signIn(uid: number): Promise<void> {
    return this.#wait<void>((resolve, reject) => {
      this.#waiting.set(0, (answer) => answer instanceof BusError && reject(answer));
      this.#signedIn = resolve;
      this.#socket.write(`\0AUTH EXTERNAL ${Buffer.from(String(uid)).toString("hex")}\r\n`);
    }).finally(() => this.#waiting.delete(0));
  }

  #wait<T>(
    start: (resolve: (value: T) => void, reject: (error: BusError) => void) => void,
  ): Promise<T> {
    if (this.#failure) return Promise.reject(this.#failure);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new BusError("The message bus did not answer in time")),
        callMs,
      );
      start(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  #receive(chunk: Buffer): void {
    this.#received = Buffer.concat([this.#received, chunk]);
    try {
      if (this.#signedIn) this.#finishSignIn(this.#signedIn);
      if (!this.#signedIn) this.#readMessages();
    } catch (error) {
      this.#end(error instanceof BusError ? error : new BusError(String(error)));
    }
  }

  #finishSignIn(signedIn: () => void): void {
    const end = this.#received.indexOf("\r\n");
    if (end < 0) return;
    if (!this.#received.toString("latin1", 0, end).startsWith("OK "))
      throw new BusError("The message bus refused this user");
    this.#received = this.#received.subarray(end + 2);
    this.#signedIn = undefined;
    this.#socket.write("BEGIN\r\n");
    signedIn();
  }

  #readMessages(): void {
    for (;;) {
      const message = decodeMessage(this.#received);
      if (!message) return;
      this.#received = this.#received.subarray(message.length);
      if (message.reply) this.#waiting.get(message.reply.replyTo)?.(message.reply);
    }
  }

  #end(failure: BusError): void {
    if (this.#failure) return;
    this.#failure = failure;
    this.#socket.destroy();
    for (const settle of this.#waiting.values()) settle(failure);
  }
}

const busService = {
  destination: "org.freedesktop.DBus",
  path: "/org/freedesktop/DBus",
  interface: "org.freedesktop.DBus",
};
