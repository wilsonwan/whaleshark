import { spawn, type ChildProcess } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { userInfo } from "node:os";

const message = {
  disconnect: 1,
  serviceRequest: 5,
  serviceAccept: 6,
  keyInit: 20,
  newKeys: 21,
  exchangeInit: 30,
  exchangeReply: 31,
  authRequest: 50,
  authFailure: 51,
  authSuccess: 52,
  authBanner: 53,
  globalRequest: 80,
  requestFailure: 82,
  channelOpen: 90,
  channelConfirmed: 91,
  windowAdjust: 93,
  data: 94,
  extendedData: 95,
  end: 96,
  close: 97,
  channelRequest: 98,
  channelSuccess: 99,
  channelFailure: 100,
} as const;

const greeting = "SSH-2.0-Tailscale";
const cipher = "aes256-gcm@openssh.com";
const maxPacketBytes = 16 * 1024;
const windowBytes = 0x7fff_ffff;

const uint32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};
const text = (value: string | Uint8Array) => {
  const bytes = Buffer.from(value as Uint8Array);
  return Buffer.concat([uint32(bytes.length), bytes]);
};
/** A number as SSH writes it: without zeros in front, and with one before a high first bit. */
const number = (bytes: Buffer) => {
  let from = 0;
  while (bytes[from] === 0) from++;
  const short = bytes.subarray(from);
  return text(short[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), short]) : short);
};
const rawKey = (key: KeyObject) => Buffer.from(key.export({ format: "jwk" }).x!, "base64url");

class Reader {
  #at = 0;
  readonly #bytes: Buffer;

  constructor(bytes: Buffer) {
    this.#bytes = bytes;
  }

  byte(): number {
    return this.#bytes[this.#at++]!;
  }

  uint32(): number {
    this.#at += 4;
    return this.#bytes.readUInt32BE(this.#at - 4);
  }

  bytes(): Buffer {
    const length = this.uint32();
    this.#at += length;
    return this.#bytes.subarray(this.#at - length, this.#at);
  }

  text(): string {
    return this.bytes().toString();
  }
}

/** One direction of the connection once its keys are known. */
class Sealed {
  readonly #key: Buffer;
  readonly #nonce: Buffer;

  constructor(key: Buffer, nonce: Buffer) {
    this.#key = key;
    this.#nonce = Buffer.from(nonce);
  }

  #next(): Buffer {
    const nonce = Buffer.from(this.#nonce);
    this.#nonce.writeBigUInt64BE(this.#nonce.readBigUInt64BE(4) + 1n, 4);
    return nonce;
  }

  seal(length: Buffer, packet: Buffer): Buffer {
    const sealing = createCipheriv("aes-256-gcm", this.#key, this.#next()).setAAD(length);
    const sealed = Buffer.concat([sealing.update(packet), sealing.final()]);
    return Buffer.concat([length, sealed, sealing.getAuthTag()]);
  }

  open(length: Buffer, sealed: Buffer, tag: Buffer): Buffer {
    const opening = createDecipheriv("aes-256-gcm", this.#key, this.#next()).setAAD(length);
    opening.setAuthTag(tag);
    return Buffer.concat([opening.update(sealed), opening.final()]);
  }
}

/** What the rules of the tailnet say: let in, ask for a confirmation in a browser, or refuse. */
export type TailnetRule = "accept" | "check" | "refuse";

interface Place {
  home: string;
  rule: () => TailnetRule;
  hostKey: { publicKey: KeyObject; privateKey: KeyObject };
  ran: (command: string, child: ChildProcess) => void;
}

/** One connection. It knows only what `ssh` needs to run one command. */
class Connection {
  readonly #socket: Socket;
  readonly #place: Place;
  #received = Buffer.alloc(0);
  #theirGreeting: string | undefined;
  #ourInit = Buffer.alloc(0);
  #theirInit = Buffer.alloc(0);
  #session: Buffer | undefined;
  #incoming: Sealed | undefined;
  #outgoing: Sealed | undefined;
  #nextIncoming: Sealed | undefined;
  #channel = 0;
  #child: ChildProcess | undefined;

  constructor(socket: Socket, place: Place) {
    this.#socket = socket;
    this.#place = place;
    socket.write(`${greeting}\r\n`);
    this.#sendInit();
    socket.on("error", () => {});
    socket.once("close", () => this.#child?.stdin?.end());
    socket.on("data", (chunk: Buffer) => {
      this.#received = Buffer.concat([this.#received, chunk]);
      this.#read();
    });
  }

  #read(): void {
    if (this.#theirGreeting === undefined) {
      const end = this.#received.indexOf("\r\n");
      if (end < 0) return;
      this.#theirGreeting = this.#received.toString("latin1", 0, end);
      this.#received = this.#received.subarray(end + 2);
    }
    while (this.#received.length >= 4) {
      const length = this.#received.readUInt32BE(0);
      const tagBytes = this.#incoming ? 16 : 0;
      const size = 4 + length + tagBytes;
      if (this.#received.length < size) return;
      const [head, body] = [this.#received.subarray(0, 4), this.#received.subarray(4, 4 + length)];
      const tag = this.#received.subarray(4 + length, size);
      const packet = this.#incoming ? this.#incoming.open(head, body, tag) : body;
      this.#received = this.#received.subarray(size);
      this.#take(packet.subarray(1, packet.length - packet[0]!));
    }
  }

  #send(...parts: (number | Buffer)[]): void {
    const payload = Buffer.concat(
      parts.map((part) => (typeof part === "number" ? Buffer.from([part]) : part)),
    );
    const block = this.#outgoing ? 16 : 8;
    const counted = payload.length + (this.#outgoing ? 1 : 5);
    let padding = block - (counted % block);
    if (padding < 4) padding += block;
    const packet = Buffer.concat([Buffer.from([padding]), payload, randomBytes(padding)]);
    const length = uint32(packet.length);
    this.#socket.write(this.#outgoing?.seal(length, packet) ?? Buffer.concat([length, packet]));
  }

  #sendInit(): void {
    const names = ["curve25519-sha256", "ssh-ed25519", cipher, cipher, "none", "none"];
    this.#ourInit = Buffer.concat([
      Buffer.from([message.keyInit]),
      randomBytes(16),
      ...[...names, "none", "none", "", ""].map(text),
      Buffer.alloc(5),
    ]);
    this.#send(this.#ourInit);
  }

  #exchange(theirs: Buffer): void {
    const own = generateKeyPairSync("x25519");
    const publicKey = createPublicKey({
      key: { kty: "OKP", crv: "X25519", x: theirs.toString("base64url") },
      format: "jwk",
    });
    const secret = number(diffieHellman({ privateKey: own.privateKey, publicKey }));
    const { hostKey } = this.#place;
    const shown = Buffer.concat([text("ssh-ed25519"), text(rawKey(hostKey.publicKey))]);
    const ours = rawKey(own.publicKey);
    const all = [
      this.#theirGreeting!,
      greeting,
      this.#theirInit,
      this.#ourInit,
      shown,
      theirs,
      ours,
    ];
    const hash = createHash("sha256")
      .update(Buffer.concat([...all.map(text), secret]))
      .digest();
    this.#session ??= hash;
    const signature = Buffer.concat([
      text("ssh-ed25519"),
      text(sign(null, hash, hostKey.privateKey)),
    ]);
    this.#send(message.exchangeReply, text(shown), text(ours), text(signature));
    this.#send(message.newKeys);
    const derived = (letter: string) =>
      createHash("sha256")
        .update(Buffer.concat([secret, hash, Buffer.from(letter), this.#session!]))
        .digest();
    this.#outgoing = new Sealed(derived("D"), derived("B").subarray(0, 12));
    this.#nextIncoming = new Sealed(derived("C"), derived("A").subarray(0, 12));
  }

  #take(payload: Buffer): void {
    const reader = new Reader(payload);
    switch (reader.byte()) {
      case message.keyInit:
        this.#theirInit = Buffer.from(payload);
        if (this.#session) this.#sendInit();
        return;
      case message.exchangeInit:
        return this.#exchange(reader.bytes());
      case message.newKeys:
        this.#incoming = this.#nextIncoming;
        return;
      case message.serviceRequest:
        return this.#send(message.serviceAccept, text(reader.bytes()));
      case message.authRequest:
        return this.#signIn();
      case message.globalRequest:
        reader.bytes();
        if (reader.byte()) this.#send(message.requestFailure);
        return;
      case message.channelOpen:
        reader.bytes();
        this.#channel = reader.uint32();
        return this.#send(
          message.channelConfirmed,
          ...[this.#channel, 0, windowBytes, maxPacketBytes].map(uint32),
        );
      case message.channelRequest: {
        reader.uint32();
        const kind = reader.text();
        const wantsReply = reader.byte();
        if (kind === "exec") this.#run(reader.text());
        const reply = kind === "exec" ? message.channelSuccess : message.channelFailure;
        if (wantsReply) this.#send(reply, uint32(this.#channel));
        return;
      }
      case message.data: {
        reader.uint32();
        const data = Buffer.from(reader.bytes());
        this.#child?.stdin?.write(data);
        return this.#send(message.windowAdjust, uint32(this.#channel), uint32(data.length));
      }
      case message.end:
        return void this.#child?.stdin?.end();
      case message.close:
      case message.disconnect:
        return void this.#socket.end();
    }
  }

  #signIn(): void {
    const say = (banner: string) => this.#send(message.authBanner, text(banner), text(""));
    switch (this.#place.rule()) {
      case "accept":
        return this.#send(message.authSuccess);
      case "check":
        return say(
          "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.example/a/1\n",
        );
      case "refuse":
        say("tailscale: tailnet policy does not permit you to SSH to this node\n");
        return this.#send(message.authFailure, text("tailscale"), 0);
    }
  }

  /** As Tailscale does, by the login shell and not in a process group of its own. */
  #run(command: string): void {
    const { home, ran } = this.#place;
    const { username, shell } = userInfo();
    const child = spawn(shell ?? "/bin/sh", ["-c", command], {
      cwd: home,
      env: { HOME: home, USER: username, SHELL: shell ?? "/bin/sh", PATH: process.env.PATH },
      stdio: "pipe",
    });
    this.#child = child;
    ran(command, child);
    child.stdin.on("error", () => {});
    const pass = (...before: (number | Buffer)[]) => {
      return (chunk: Buffer) => {
        for (let at = 0; at < chunk.length; at += maxPacketBytes)
          this.#send(...before, text(chunk.subarray(at, at + maxPacketBytes)));
      };
    };
    child.stdout.on("data", pass(message.data, uint32(this.#channel)));
    child.stderr.on("data", pass(message.extendedData, uint32(this.#channel), uint32(1)));
    child.once("close", (code) => {
      if (this.#socket.destroyed) return;
      const channel = uint32(this.#channel);
      this.#send(message.end, channel);
      this.#send(message.channelRequest, channel, text("exit-status"), 0, uint32(code ?? 1));
      this.#send(message.close, channel);
    });
  }
}

/**
 * Stands in for Tailscale SSH: it greets as that does, asks for no key, and hands the command that
 * it is given to the login shell. It listens only on this computer.
 */
export class TailscaleSsh {
  readonly port: number;
  readonly hostKey: string;
  rule: TailnetRule = "accept";
  /** The commands that it ran. */
  readonly commands: string[] = [];
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();
  readonly #children = new Set<ChildProcess>();

  private constructor(server: Server, port: number, hostKey: string) {
    this.#server = server;
    this.port = port;
    this.hostKey = hostKey;
  }

  static async start(home: string): Promise<TailscaleSsh> {
    const hostKey = generateKeyPairSync("ed25519");
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const shown = Buffer.concat([text("ssh-ed25519"), text(rawKey(hostKey.publicKey))]);
    const { port } = server.address() as { port: number };
    const made = new TailscaleSsh(server, port, `ssh-ed25519 ${shown.toString("base64")}`);
    server.on("connection", (socket) => {
      made.#sockets.add(socket);
      socket.once("close", () => made.#sockets.delete(socket));
      new Connection(socket, {
        home,
        hostKey,
        rule: () => made.rule,
        ran: (command, child) => {
          made.commands.push(command);
          made.#children.add(child);
          child.once("close", () => made.#children.delete(child));
        },
      });
    });
    return made;
  }

  stop(): void {
    this.#server.close();
    for (const socket of this.#sockets) socket.destroy();
    for (const child of this.#children) child.kill("SIGKILL");
  }
}
