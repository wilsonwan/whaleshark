import type { PhonePairing } from "@whaleshark/protocol";
import type { SessionClock } from "../timeline.ts";
import { AdbRefused, AdbUnreachable, type Adb } from "./adb.ts";
import { DeviceRefused, type PlatformPairing } from "./platform.ts";

/** adb itself gives up a pairing after 10 seconds, and a connection only after minutes. */
const answerMs = 15_000;
const lookAgainMs = 500;
/** adb hears of a phone within a second or two, and of all of them again after it started. */
const findMs = 5_000;
/** For a phone that was not found by itself before. */
const findShortlyMs = 1_000;

const kinds = { code: "_adb-tls-pairing._tcp", connection: "_adb-tls-connect._tcp" } as const;

interface FoundPhone {
  /** The same for a phone whatever it offers. */
  name: string;
  address: string;
}

/** Those that offer `kind`, from what adb lists of its network. */
export function readServices(text: string, kind: keyof typeof kinds): FoundPhone[] {
  return text.split("\n").flatMap((line) => {
    const [name, offered, address] = line.trim().split("\t");
    const isKind = offered?.replace(/\.$/, "") === kinds[kind];
    return isKind && name && address ? [{ name, address }] : [];
  });
}

type Tried = { is: "paired"; name: string | undefined } | { is: "refused" | "silent" };

export interface AndroidPairingOptions {
  adb: () => Adb;
  clock: SessionClock;
}

/** Pairs with phones that show a code under "Wireless debugging". */
export class AndroidPairing implements PlatformPairing {
  readonly #options: AndroidPairingOptions;

  constructor(options: AndroidPairingOptions) {
    this.#options = options;
  }

  async pair(code: string, address?: string): Promise<PhonePairing> {
    const addresses = address ? [address] : await this.#showingCode();
    const tried = await Promise.all(addresses.map((each) => this.#pairAt(each, code)));
    const paired = tried.find((each) => each.is === "paired");
    if (paired)
      return (await this.#connectTo(paired.name, address ? findShortlyMs : findMs))
        ? "connected"
        : "paired";
    if (tried.some(({ is }) => is === "refused"))
      throw new DeviceRefused(
        "The phone did not take this code. Choose “Pair device with pairing code” again, and type the new one.",
      );
    if (!address) return "not-found";
    throw new DeviceRefused(
      "No phone answers there. The address works only while the phone shows the code.",
    );
  }

  async connect(address: string): Promise<void> {
    if (await this.#connected(address)) return;
    throw new DeviceRefused(
      "No phone answers there. Look at “Wireless debugging” on the phone again, as the address changes.",
    );
  }

  async #showingCode(): Promise<string[]> {
    const found = await this.#within(findMs, async () => {
      const phones = await this.#services("code");
      return phones.length > 0 && phones;
    });
    return (found || []).map(({ address }) => address);
  }

  async #pairAt(address: string, code: string): Promise<Tried> {
    try {
      const { isDone, text } = await this.#options.adb().say(`pair:${code}:${address}`, answerMs);
      if (isDone && text.startsWith("Successfully paired"))
        return { is: "paired", name: /\[guid=([^\]]+)\]/.exec(text)?.[1] };
      return { is: /start pairing client/i.test(text) ? "silent" : "refused" };
    } catch (error) {
      if (error instanceof AdbRefused) return { is: "silent" };
      throw said(error);
    }
  }

  async #connectTo(name: string | undefined, withinMs: number): Promise<boolean> {
    if (name === undefined) return false;
    const isConnected = await this.#within(withinMs, async () => {
      const phones = await this.#services("connection");
      return (
        phones.some((phone) => phone.name === name) &&
        (await this.#connected(`${name}.${kinds.connection}`))
      );
    });
    return isConnected === true;
  }

  async #connected(target: string): Promise<boolean> {
    try {
      const { text } = await this.#options.adb().say(`connect:${target}`, answerMs);
      return /^(already )?connected to /.test(text) || text.startsWith("failed to authenticate");
    } catch (error) {
      if (error instanceof AdbRefused) return false;
      throw said(error);
    }
  }

  async #services(kind: keyof typeof kinds): Promise<FoundPhone[]> {
    try {
      const { isDone, text } = await this.#options.adb().say("mdns:services");
      return isDone ? readServices(text, kind) : [];
    } catch (error) {
      if (error instanceof AdbRefused) return [];
      throw said(error);
    }
  }

  /** Tries until it gives something, or for that long. */
  async #within<T>(withinMs: number, attempt: () => Promise<T | false>): Promise<T | false> {
    const { clock } = this.#options;
    const end = clock.now() + withinMs;
    for (;;) {
      const found = await attempt();
      if (found || clock.now() >= end) return found;
      await new Promise<void>((resolve) => clock.setTimeout(resolve, lookAgainMs));
    }
  }
}

const said = (error: unknown) =>
  error instanceof AdbUnreachable
    ? new DeviceRefused("The Android tools of this computer do not answer.")
    : error;
