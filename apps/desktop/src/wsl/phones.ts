import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { ServerConnection } from "../server-connection";
import { doorAddresses, firstAddress, type DoorAddress } from "./door-addresses";
import { Door, doorPort, type DoorOptions } from "./door";
import type { LinuxHere } from "./local";
import {
  installPhoneSshScript,
  noSuchUser,
  portTaken,
  removePhoneSshScript,
  userNameScript,
} from "./phone-ssh";
import { systemId } from "./systems";

const fileName = "linux-phones.json";
/** Linux may first have to download its SSH server. */
const installMs = 10 * 60_000;
const removeMs = 60_000;

export type DoorReply = { door: { port: number; addresses: DoorAddress[] } } | { message: string };

export interface LinuxPhonesOptions {
  linux: Pick<LinuxHere, "run" | "state">;
  connection: Pick<
    ServerConnection,
    "openPhones" | "onPhones" | "onStateChange" | "request" | "state"
  >;
  /** The app's own folder for what it keeps. */
  folder: string;
  log: (line: string) => void;
  port?: DoorOptions["port"];
  addresses?: () => Promise<DoorAddress[]>;
}

/** The systems in which the app put the SSH server for phones. */
class Systems {
  #path: string;
  constructor(folder: string) {
    this.#path = join(folder, fileName);
  }
  read(): string[] {
    try {
      const { systems } = JSON.parse(readFileSync(this.#path, "utf8")) as { systems?: unknown };
      return Array.isArray(systems)
        ? systems.filter((id): id is string => typeof id === "string" && systemId.test(id))
        : [];
    } catch {
      return [];
    }
  }
  write(systems: readonly string[]): void {
    const made = `${this.#path}.${process.pid}`;
    writeFileSync(made, JSON.stringify({ systems: [...new Set(systems)] }) + "\n");
    renameSync(made, this.#path);
  }
}

/**
 * Lets phones reach the server in Linux through this Windows computer. The door is open only while
 * a code is shown or a phone is let in. When the last phone goes, so does the SSH server for them.
 */
export class LinuxPhones {
  #options: LinuxPhonesOptions;
  #systems: Systems;
  #door: Door;
  #showing = false;
  #count?: number;
  #closed = false;
  #work: Promise<unknown> = Promise.resolve();
  #stop: (() => void)[];

  constructor(options: LinuxPhonesOptions) {
    this.#options = options;
    this.#systems = new Systems(options.folder);
    const { connection, log, port } = options;
    this.#door = new Door({ through: () => connection.openPhones, port, log });
    this.#stop = [
      connection.onStateChange(() => void this.#connection()),
      connection.onPhones((count) => {
        this.#count = count;
        void this.#settle();
      }),
    ];
    void this.#connection();
  }

  get door(): Pick<Door, "state" | "port"> {
    return this.#door;
  }

  #connected(): boolean {
    return this.#options.connection.state.state === "connected";
  }

  async #connection(): Promise<void> {
    if (!this.#connected()) {
      this.#count = undefined;
      this.#door.close();
      return;
    }
    if (this.#count !== undefined || !this.#options.connection.openPhones) return;
    const reply = await this.#options.connection.request("phones.subscribe", {});
    if (this.#closed || reply.outcome !== "result" || !this.#connected()) return;
    this.#count ??= (reply.result as { phones: unknown[] }).phones.length;
    await this.#settle();
  }

  #installed(): boolean {
    const { chosen } = this.#options.linux.state;
    return chosen !== null && this.#systems.read().includes(chosen);
  }

  /** Whether the door should be open. */
  #wanted(): boolean {
    return !this.#closed && this.#connected() && (this.#showing || (this.#count ?? 0) > 0);
  }

  async #settle(): Promise<void> {
    if (this.#wanted() && this.#installed()) {
      await this.#door.open();
      return;
    }
    this.#door.close();
    if (this.#count === 0 && this.#installed()) await this.#queue(() => this.#remove());
  }

  /** One script at a time changes the SSH server. */
  #queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#work.then(work);
    this.#work = next.catch(() => {});
    return next;
  }

  async #remove(): Promise<void> {
    const { linux, log } = this.#options;
    const { chosen } = linux.state;
    if (this.#wanted() || this.#closed || !chosen || !this.#installed()) return;
    const run = await linux.run(removePhoneSshScript, { root: true, timeoutMs: removeMs });
    if (run?.kind !== "done" || run.exitCode !== 0)
      return log("The SSH server for phones was not removed from Linux. The app tries again later");
    this.#systems.write(this.#systems.read().filter((id) => id !== chosen));
    log("Removed the SSH server for phones from Linux");
  }

  async #install(): Promise<string | undefined> {
    const { linux, log } = this.#options;
    const { chosen } = linux.state;
    const asked = await linux.run(userNameScript, { timeoutMs: removeMs });
    const user =
      asked?.kind === "done" ? /^WHALESHARK-USER (\S+)$/m.exec(asked.output)?.[1] : undefined;
    if (!user || !chosen) return "Whaleshark cannot reach Linux on this computer.";
    this.#systems.write([...this.#systems.read(), chosen]);
    const run = await linux.run(installPhoneSshScript, {
      root: true,
      input: `${user}\n`,
      timeoutMs: installMs,
    });
    if (run?.kind === "done" && run.exitCode === 0) return;
    const code = run?.kind === "done" ? run.exitCode : undefined;
    log(
      `The SSH server for phones was not set up (${code ?? "it did not end"}): ${run?.kind === "done" ? run.output.slice(-2000) : ""}`,
    );
    if (code === noSuchUser)
      return "The user of Linux on this computer cannot sign in over SSH. Set up Linux with an ordinary user, then try again.";
    if (code === portTaken)
      return "Another program in Linux uses the port that Whaleshark needs for phones. Restart Linux, then try again.";
    return "Linux could not get an SSH server for phones. Check that this computer is online, then try again.";
  }

  /** Gets everything ready for a code, and keeps the door open until `done`. */
  async prepare(): Promise<DoorReply> {
    this.#showing = true;
    let ready = false;
    try {
      const reply = await this.#prepare();
      ready = "door" in reply;
      return reply;
    } finally {
      if (!ready) this.done();
    }
  }

  async #prepare(): Promise<DoorReply> {
    if (!this.#options.connection.openPhones)
      return {
        message: this.#connected()
          ? "The server on this computer is older than this. Update it, then try again."
          : "The server on this computer is not connected.",
      };
    const addresses = await (this.#options.addresses ?? ownAddresses)();
    if (!addresses.length)
      return {
        message:
          "This computer is on no network that a phone can reach. Connect it to your network or to Tailscale, then try again.",
      };
    const problem = await this.#queue(() => this.#install());
    if (problem) return { message: problem };
    if (!this.#wanted()) return { message: "The connection to the server on this computer ended." };
    const state = await this.#door.open();
    if (state === "port-taken")
      return {
        message: `Another program on this computer uses port ${this.#options.port ?? doorPort}, which phones need. Close it, then try again.`,
      };
    const { port } = this.#door;
    return state === "open" && port !== undefined
      ? { door: { port, addresses } }
      : { message: "This computer did not open the port for phones. Restart it, then try again." };
  }

  /** The code is no longer shown. */
  done(): void {
    this.#showing = false;
    void this.#settle();
  }

  close(): void {
    this.#closed = true;
    for (const stop of this.#stop) stop();
    this.#door.close();
  }
}

const ownAddresses = async () => doorAddresses(networkInterfaces(), await firstAddress());
