import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { readExactly } from "./adb.ts";

export interface FakeDevice {
  serial: string;
  state: string;
  /** What a shell command prints. Undefined leaves the command open. */
  shell?(command: string): Buffer | string | undefined;
  /** Takes the socket of a shell command that reads. False leaves it to `shell`. */
  feed?(command: string, socket: Socket): boolean;
  /** Takes an opened `localabstract:` socket. Without it nothing listens there. */
  open?(name: string, socket: Socket): void;
}

const counted = (text: string) => `${Buffer.byteLength(text).toString(16).padStart(4, "0")}${text}`;

/** Answers as adb's own server does, for the services that the devices of the server use. */
export class FakeAdb {
  readonly pushed: { path: string; bytes: Buffer }[] = [];
  readonly commands: string[] = [];
  /** What it says about a service of its own. One that starts with `Failed` is told as a failure. */
  says: (service: string) => string | undefined = () => undefined;
  readonly #devices: FakeDevice[] = [];
  readonly #trackers = new Set<Socket>();
  readonly #sockets = new Set<Socket>();
  readonly #server: Server;

  constructor() {
    this.#server = createServer((socket) => {
      this.#sockets.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => {
        this.#sockets.delete(socket);
        this.#trackers.delete(socket);
      });
      this.#serve(socket).catch(() => socket.destroy());
    });
  }

  async listen(port = 0): Promise<number> {
    await new Promise<void>((resolve) => this.#server.listen(port, "127.0.0.1", resolve));
    return (this.#server.address() as AddressInfo).port;
  }

  get openSockets(): number {
    return this.#sockets.size;
  }

  get trackers(): number {
    return this.#trackers.size;
  }

  set(...devices: FakeDevice[]): void {
    this.#devices.splice(0, Infinity, ...devices);
    for (const socket of this.#trackers) socket.write(this.#list());
  }

  disconnectTrackers(): void {
    for (const socket of this.#trackers) socket.destroy();
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  #list(): string {
    const lines = this.#devices.map(({ serial, state }) => `${serial}  ${state} transport_id:1\n`);
    return counted(lines.join(""));
  }

  async #serve(socket: Socket): Promise<void> {
    let device: FakeDevice | undefined;
    for (;;) {
      const size = parseInt((await readExactly(socket, 4)).toString(), 16);
      const service = (await readExactly(socket, size)).toString();
      const [, serial] = /^host:transport:(.*)$/.exec(service) ?? [];
      if (service === "host:track-devices-l") {
        this.#trackers.add(socket);
        socket.write(`OKAY${this.#list()}`);
        return;
      }
      if (serial) {
        device = this.#devices.find((each) => each.serial === serial);
        if (!device) return void socket.end(`FAIL${counted(`device '${serial}' not found`)}`);
        socket.write("OKAY");
        continue;
      }
      const said = service.startsWith("host:") && this.says(service.slice("host:".length));
      if (typeof said === "string")
        return void socket.end(`OKAY${said.startsWith("Failed") ? "FAIL" : ""}${counted(said)}`);
      return this.#open(socket, service, device);
    }
  }

  async #open(socket: Socket, service: string, device: FakeDevice | undefined): Promise<void> {
    const [, kind, rest = ""] = /^(\w+):(.*)$/s.exec(service) ?? [];
    if (kind === "exec") {
      this.commands.push(rest);
      socket.write("OKAY");
      if (device?.feed?.(rest, socket)) return;
      const printed = device?.shell?.(rest);
      if (printed !== undefined) socket.end(printed);
      else socket.resume();
      return;
    }
    if (kind === "localabstract" && device?.open) {
      socket.write("OKAY");
      return device.open(rest, socket);
    }
    if (kind !== "sync") return void socket.end(`FAIL${counted("closed")}`);
    socket.write("OKAY");
    let path = "";
    const parts: Buffer[] = [];
    for (;;) {
      const head = await readExactly(socket, 8);
      const id = head.toString("latin1", 0, 4);
      if (id === "DONE") break;
      const data = await readExactly(socket, head.readUInt32LE(4));
      if (id === "SEND") path = data.toString();
      else parts.push(data);
    }
    this.pushed.push({ path, bytes: Buffer.concat(parts) });
    socket.write(Buffer.from("OKAY\0\0\0\0"));
  }
}
