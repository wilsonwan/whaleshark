import { connect, type Socket } from "node:net";

/** Where adb's own server listens when nothing says otherwise. */
export const adbPort = 5037;
const answerMs = 10_000;
const maxAnswerBytes = 1024 * 1024;
const syncBytes = 64 * 1024;

/** adb's server does not run, or nothing answers for it. */
export class AdbUnreachable extends Error {}
/** adb's server, or the device behind it, refused what was asked. Never holds the device's own words. */
export class AdbRefused extends Error {}

/** Reads exactly `size` bytes. What came after them stays in the socket. Rejects when it ends first. */
export function readExactly(socket: Socket, size: number): Promise<Buffer> {
  if (size === 0) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve, reject) => {
    const stop = () => {
      socket.off("readable", attempt);
      socket.off("close", ended);
      socket.off("end", ended);
    };
    const attempt = () => {
      const bytes = socket.read(size) as Buffer | null;
      if (bytes === null) return;
      stop();
      if (bytes.length === size) resolve(bytes);
      else reject(new AdbRefused("adb ended the connection"));
    };
    const ended = () => {
      stop();
      reject(new AdbRefused("adb ended the connection"));
    };
    socket.on("readable", attempt);
    socket.once("close", ended);
    socket.once("end", ended);
    if (socket.destroyed) return ended();
    attempt();
  });
}

const readWord = async (socket: Socket) => (await readExactly(socket, 4)).toString("latin1");

async function readText(socket: Socket, length?: string): Promise<string> {
  const size = parseInt(length ?? (await readWord(socket)), 16);
  if (!Number.isInteger(size)) throw new AdbRefused("adb answered with something unreadable");
  return (await readExactly(socket, size)).toString("utf8");
}

async function ask(socket: Socket, service: string): Promise<void> {
  const text = Buffer.from(service);
  socket.write(Buffer.concat([Buffer.from(text.length.toString(16).padStart(4, "0")), text]));
  const status = await readWord(socket);
  if (status === "OKAY") return;
  throw new AdbRefused(
    status === "FAIL" ? "adb or the device refused" : "adb answered something else",
  );
}

/** Speaks to adb's server directly, so that no other version of adb ever restarts it. */
export class Adb {
  readonly #port: number;

  constructor(port: number = adbPort) {
    this.#port = port;
  }

  async #within<T>(work: (socket: Socket) => Promise<T>): Promise<T> {
    const socket = await this.#connect();
    const timer = setTimeout(() => socket.destroy(), answerMs);
    try {
      return await work(socket);
    } catch (error) {
      socket.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  #connect(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = connect({ port: this.#port, host: "127.0.0.1" });
      const failed = (error: Error) =>
        reject(new AdbUnreachable("adb does not run", { cause: error }));
      socket.once("error", failed);
      socket.once("connect", () => {
        socket.off("error", failed);
        socket.on("error", () => socket.destroy());
        socket.setNoDelay(true);
        resolve(socket);
      });
    });
  }

  /** Opens a service of adb's server. The caller owns the socket, and destroys it. */
  host(service: string): Promise<Socket> {
    return this.#within(async (socket) => {
      await ask(socket, `host:${service}`);
      return socket;
    });
  }

  /**
   * What adb's server says about something it does itself, such as `connect:<address>`, and whether
   * it says that this failed. Rejects when it does not know the service or takes too long.
   */
  async say(service: string, withinMs = answerMs): Promise<{ isDone: boolean; text: string }> {
    const socket = await this.host(service);
    const timer = setTimeout(() => socket.destroy(), withinMs);
    try {
      const word = await readWord(socket);
      return word === "FAIL"
        ? { isDone: false, text: await readText(socket) }
        : { isDone: true, text: await readText(socket, word) };
    } finally {
      clearTimeout(timer);
      socket.destroy();
    }
  }

  /** Opens a service of a device, such as `exec:<command>`. The caller destroys the socket. */
  device(serial: string, service: string): Promise<Socket> {
    return this.#within(async (socket) => {
      await ask(socket, `host:transport:${serial}`);
      await ask(socket, service);
      return socket;
    });
  }

  /** What a command on the device prints. Rejects when that is over `maxBytes` or takes too long. */
  async run(
    serial: string,
    command: string,
    maxBytes = maxAnswerBytes,
    withinMs = answerMs,
  ): Promise<Buffer> {
    const socket = await this.device(serial, `exec:${command}`);
    let isLate = false;
    const timer = setTimeout(() => {
      isLate = true;
      socket.destroy(new Error("late"));
    }, withinMs);
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of socket as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > maxBytes) throw new AdbRefused("The device answered too much");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    } catch (error) {
      if (isLate) throw new AdbRefused("The device did not answer in time");
      throw error;
    } finally {
      clearTimeout(timer);
      socket.destroy();
    }
  }

  async push(serial: string, bytes: Uint8Array, path: string): Promise<void> {
    const socket = await this.device(serial, "sync:");
    const timer = setTimeout(() => socket.destroy(), answerMs);
    const send = (id: string, value: number, data?: Uint8Array) => {
      const head = Buffer.alloc(8);
      head.write(id, "latin1");
      head.writeUInt32LE(value, 4);
      socket.write(data ? Buffer.concat([head, data]) : head);
    };
    try {
      const target = Buffer.from(`${path},${0o100644}`);
      send("SEND", target.length, target);
      for (let from = 0; from < bytes.length; from += syncBytes) {
        const part = bytes.subarray(from, from + syncBytes);
        send("DATA", part.length, part);
      }
      send("DONE", 0);
      const answer = await readExactly(socket, 8);
      if (answer.toString("latin1", 0, 4) !== "OKAY")
        throw new AdbRefused("The device did not take the file");
    } finally {
      clearTimeout(timer);
      socket.destroy();
    }
  }

  /**
   * Gives the list of devices now and after each change, until `stop` or until adb's server ends,
   * which `ended` tells.
   */
  async track(changed: (list: TrackedDevice[]) => void, ended: () => void): Promise<() => void> {
    const socket = await this.host("track-devices-l");
    let isStopped = false;
    const follow = async () => {
      for (;;) {
        const text = await readText(socket);
        if (isStopped) return;
        changed(readDevices(text));
      }
    };
    follow().catch(() => {
      socket.destroy();
      if (!isStopped) ended();
    });
    return () => {
      isStopped = true;
      socket.destroy();
    };
  }
}

export interface TrackedDevice {
  serial: string;
  /** adb's own word, such as `device`, `offline`, `unauthorized` or `no permissions`. */
  state: string;
  /** Reached over the network and not by cable. */
  isWireless: boolean;
}

const network = /:\d+$|\._adb(?:-tls-connect)?\._tcp\.?$/;

export function readDevices(text: string): TrackedDevice[] {
  return text.split("\n").flatMap((line) => {
    const [, serial, state] = /^(.+\._tcp\.?|\S+)\s+(no permissions|\S+)/.exec(line) ?? [];
    return serial && state ? [{ serial, state, isWireless: network.test(serial) }] : [];
  });
}
