import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { backoffWait, sshBackoff, type ServerConnection } from "../server-connection";
import { plainText } from "../ssh/text";
import { doorAddresses, firstAddress, type DoorAddress } from "./door-addresses";
import { Door, doorPort, type DoorState } from "./door";
import type { Firewall, FirewallFacts, NetworkKind, OpenNetwork } from "./firewall";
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
const answerMs = 15_000;
const lookMs = 60_000;
/** Windows is asked about its rules this often, and at once when the network changes. */
const looksPerRead = 5;

/** The rules that the version before had, and `renew` makes again for this one. */
export interface Renewal {
  /** What the person agreed to besides private networks and Tailscale. */
  networks: readonly OpenNetwork[];
  /** The person was asked already and chose to wait. */
  later: boolean;
}

export type RuleReply = { ok: true } | { ok: false; message: string };

export interface PhonesState {
  open: boolean;
  /** What goes on before a code can be shown. */
  step?: "permission" | "linux" | "check";
  /** Why phones that are let in cannot connect. */
  problem?: string;
  /** All that is wrong is that Windows lets in the app as it was before an update. */
  renew?: Renewal;
  /** The kinds of network that Windows lets phones in from because the person agreed. */
  agreed?: readonly OpenNetwork[];
}

/** What Windows needs from the person before phones can connect. */
export type DoorNeeds =
  | {
      permission: boolean;
      /** Another rule blocks this program, and the permission turns it off. */
      blocked?: true;
      /** The kind of the network this computer is on, while its other computers are kept out. */
      network?: OpenNetwork;
    }
  | { message: string };

/** What the person agreed to after `needs`. */
export interface DoorAgreement {
  /** Computers in networks of this kind may connect, though Windows does not count it as private. */
  network?: OpenNetwork;
  /** A rule that blocks this program is turned off. */
  unblock?: boolean;
}

export type DoorReply =
  | {
      door: { port: number; addresses: { address: string; tailnet: boolean }[] };
      note?: string;
    }
  | { message: string };

export interface LinuxPhonesOptions {
  linux: Pick<LinuxHere, "run" | "state">;
  connection: Pick<
    ServerConnection,
    "openPhones" | "onPhones" | "onStateChange" | "request" | "state"
  >;
  firewall: Pick<Firewall, "read" | "allow">;
  /** This program, whose folder an update changes. */
  program: string;
  /** The app's own folder for what it keeps. */
  folder: string;
  log: (line: string) => void;
  port?: number;
  addresses?: () => DoorAddress[];
}

interface Kept {
  /** The systems in which the app put the SSH server for phones. */
  systems: string[];
  /** The program that the person did not want to let in yet. */
  later?: string;
}

class Store {
  #path: string;
  constructor(folder: string) {
    this.#path = join(folder, fileName);
  }
  read(): Kept {
    try {
      const { systems, later } = JSON.parse(readFileSync(this.#path, "utf8")) as Partial<
        Record<string, unknown>
      >;
      return {
        systems: Array.isArray(systems)
          ? systems.filter((id): id is string => typeof id === "string" && systemId.test(id))
          : [],
        ...(typeof later === "string" && { later }),
      };
    } catch {
      return { systems: [] };
    }
  }
  write(change: Partial<Kept>): void {
    const next = { ...this.read(), ...change };
    const made = `${this.#path}.${process.pid}`;
    writeFileSync(made, JSON.stringify({ ...next, systems: [...new Set(next.systems)] }) + "\n");
    renameSync(made, this.#path);
  }
}

const again = "Press Add a phone to set this right.";
const notAdded =
  "Windows did not add the rule that lets phones through its firewall, so phones cannot connect. Try again. On a computer from work, ask the people who manage it.";
const unread = "Windows did not say what its firewall lets through. Try again.";
const portText = (port: number) =>
  `Another program on this computer uses port ${port}, which phones need. Close it, then try again.`;

/** Why nothing would come in, whatever the person allows. */
function unheeded({ heeds }: FirewallFacts): string | undefined {
  if (heeds === "organisation")
    return "The people who manage this computer decide what its firewall lets in, so Whaleshark cannot let phones in. Ask them to allow it.";
  if (heeds === "nothing-comes-in")
    return "Windows is set to block all incoming connections. Turn that off in the firewall settings of Windows, then try again.";
}

const openNetworks: readonly OpenNetwork[] = ["public", "organisation"];

const hasRules = ({ rules, blocked }: FirewallFacts) => rules.private && rules.tailnet && !blocked;

/** Whether the only thing wrong is that the rules name the program from before an update. */
const isMoved = (facts: FirewallFacts) =>
  !hasRules(facts) &&
  !facts.blocked &&
  !unheeded(facts) &&
  facts.earlier.includes("private") &&
  facts.earlier.includes("tailnet");

const noLongerIn = (facts: FirewallFacts) =>
  isMoved(facts)
    ? "Phones cannot connect until Windows allows the new version of Whaleshark."
    : `The firewall of Windows no longer lets phones in, so Whaleshark closed the way in for them. ${again}`;

const kindOf = ({ networks }: FirewallFacts, { adapter }: DoorAddress): NetworkKind =>
  networks[adapter] ?? "public";

const lets = (facts: FirewallFacts, address: DoorAddress) =>
  address.tailnet || facts.rules[kindOf(facts, address)];

/** The kind of the network this computer is on, when its rules keep that network out. */
function keptOut(facts: FirewallFacts, addresses: readonly DoorAddress[]) {
  const current = addresses.find(({ tailnet }) => !tailnet);
  if (!current || lets(facts, current)) return;
  const kind = kindOf(facts, current);
  return kind === "private" ? undefined : kind;
}

/**
 * Lets phones reach the server in Linux through this Windows computer. The door is open only while
 * a code is shown or a phone is let in, and only while Windows' firewall has the app's rules. When
 * the last phone goes, so does the SSH server for them.
 */
export class LinuxPhones {
  state: PhonesState = { open: false };
  #options: LinuxPhonesOptions;
  #port: number;
  #store: Store;
  #door: Door;
  #showing = false;
  #count?: number;
  #number?: number;
  #closed = false;
  #work: Promise<unknown> = Promise.resolve();
  #stop: (() => void)[];
  #listeners = new Set<(state: PhonesState) => void>();
  #retry?: ReturnType<typeof setTimeout>;
  #timer?: ReturnType<typeof setInterval>;
  #looks = 0;
  #seen = "";

  constructor(options: LinuxPhonesOptions) {
    this.#options = options;
    this.#port = options.port ?? doorPort;
    this.#store = new Store(options.folder);
    const { connection, log } = options;
    this.#door = new Door({
      through: () => connection.openPhones,
      own: () => this.#addresses().map(({ address }) => address),
      port: this.#port,
      log,
    });
    this.#stop = [
      connection.onStateChange((state) => void this.#connection(state)),
      connection.onPhones((count) => {
        this.#count = count;
        this.#settle();
      }),
    ];
    void this.#connection(connection.state);
  }

  onChange(listener: (state: PhonesState) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #show(change: Partial<PhonesState>): void {
    const { step, problem, renew, agreed } = { ...this.state, ...change };
    const next = {
      open: this.#door.state === "open",
      ...(step && { step }),
      ...(problem !== undefined && { problem }),
      ...(renew && { renew }),
      ...(agreed?.length && { agreed }),
    };
    if (this.#closed || JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    for (const listener of this.#listeners) listener(next);
  }

  #addresses(first?: string): DoorAddress[] {
    return this.#options.addresses?.() ?? doorAddresses(networkInterfaces(), first);
  }

  #connected(): boolean {
    return this.#number !== undefined;
  }

  async #connection(state: ServerConnection["state"]): Promise<void> {
    const number = state.state === "connected" ? state.connection : undefined;
    if (number === this.#number) return;
    clearTimeout(this.#retry);
    this.#number = number;
    this.#count = undefined;
    if (number === undefined) {
      this.#settle();
      return;
    }
    await this.#subscribe(number, 0);
  }

  async #subscribe(number: number, failures: number) {
    if (!this.#options.connection.openPhones) return;
    const reply = await this.#options.connection.request("phones.subscribe", {});
    if (this.#closed || this.#number !== number) return;
    if (reply.outcome !== "result") {
      if (reply.outcome === "error" && reply.code === "unknown_method") return;
      this.#retry = setTimeout(
        () => void this.#subscribe(number, failures + 1),
        backoffWait(failures + 1, Math.random(), sshBackoff),
      );
      return;
    }
    this.#count ??= (reply.result as { phones: unknown[] }).phones.length;
    this.#settle();
  }

  #installed(): boolean {
    const { chosen } = this.#options.linux.state;
    return chosen !== null && this.#store.read().systems.includes(chosen);
  }

  /** Whether the door should be open. */
  #wanted(): boolean {
    return (
      !this.#closed &&
      this.#connected() &&
      (this.#showing || (this.#count ?? 0) > 0) &&
      this.#installed()
    );
  }

  /** One thing at a time changes Windows, Linux and the door. */
  #queue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#work.then(work);
    this.#work = next.catch(() => {});
    return next;
  }

  #settle(): void {
    if (this.#wanted()) this.#timer ??= setInterval(() => this.#look(), lookMs);
    else {
      clearInterval(this.#timer);
      this.#timer = undefined;
      this.#door.close();
      this.#show({ problem: undefined, renew: undefined });
    }
    const number = this.#number;
    if (number === undefined) return;
    this.#queue(() => this.#apply(number)).catch((error: unknown) =>
      this.#options.log(`The door for phones could not be set right: ${String(error)}`),
    );
  }

  #look(): void {
    const seen = JSON.stringify(this.#addresses());
    if (seen === this.#seen && ++this.#looks < looksPerRead) return;
    this.#seen = seen;
    this.#looks = 0;
    this.#settle();
  }

  async #apply(number = this.#number): Promise<void> {
    if (number !== this.#number) return;
    if (!this.#wanted()) {
      if (this.#count === 0) await this.#tellDoor();
      if (this.#count === 0 && !this.#showing && this.#installed()) await this.#remove();
      return;
    }
    const facts = await this.#read();
    if (number !== this.#number || !this.#wanted() || (!facts && this.#door.state === "open"))
      return;
    const problem = await this.#openWith(facts);
    if (number !== this.#number) return;
    this.#show({ problem, renew: facts && isMoved(facts) ? this.#renewal(facts) : undefined });
    await this.#tellDoor(facts);
  }

  async #tellDoor(facts?: FirewallFacts): Promise<void> {
    const { connection } = this.#options;
    if (!this.#connected() || !connection.openPhones) return;
    const addresses =
      facts && this.#door.state === "open"
        ? this.#addresses().filter((address) => lets(facts, address))
        : [];
    const door = addresses.length
      ? { port: this.#port, addresses: addresses.map(({ address }) => address).slice(0, 8) }
      : null;
    await connection.request("computers.door", { door });
  }

  async #read(): Promise<FirewallFacts | undefined> {
    const facts = await this.#options.firewall.read();
    if (facts) this.#show({ agreed: openNetworks.filter((kind) => facts.rules[kind]) });
    return facts;
  }

  /** Reads again what Windows lets in, for `state.agreed`. */
  look(): void {
    void this.#queue(() => this.#read());
  }

  #renewal({ earlier }: FirewallFacts): Renewal {
    return {
      networks: openNetworks.filter((kind) => earlier.includes(kind)),
      later: this.#store.read().later === this.#options.program,
    };
  }

  /** Opens the door when the rules are there, and closes it when they are not. Says what is wrong. */
  async #openWith(facts: FirewallFacts | undefined): Promise<string | undefined> {
    const reason = !facts
      ? unread
      : (unheeded(facts) ?? (hasRules(facts) ? undefined : noLongerIn(facts)));
    if (reason) {
      this.#door.close();
      return reason;
    }
    const state = await this.#door.open();
    if (state !== "open") return this.#doorProblem(state);
    const addresses = this.#addresses();
    if (!facts || !keptOut(facts, addresses)) return;
    return addresses.some(({ tailnet }) => tailnet)
      ? `Phones in this network cannot connect, because Windows does not count it as private. Over Tailscale they can. ${again}`
      : `Phones cannot connect in this network, because Windows does not count it as private. ${again}`;
  }

  #doorProblem(state: DoorState): string {
    return state === "port-taken"
      ? portText(this.#port)
      : "Windows did not open the port for phones. Restart Whaleshark, then try again.";
  }

  async #remove(): Promise<void> {
    const { linux, log } = this.#options;
    const { chosen } = linux.state;
    if (this.#closed || !chosen) return;
    const run = await linux.run(removePhoneSshScript, { root: true, timeoutMs: removeMs });
    if (run?.kind !== "done" || run.exitCode !== 0)
      return log("The SSH server for phones was not removed from Linux. The app tries again later");
    this.#store.write({ systems: this.#store.read().systems.filter((id) => id !== chosen) });
    log("Removed the SSH server for phones from Linux");
  }

  async #install(): Promise<string | undefined> {
    const { linux, log } = this.#options;
    const { chosen } = linux.state;
    const asked = await linux.run(userNameScript, { timeoutMs: removeMs });
    const user =
      asked?.kind === "done" ? /^WHALESHARK-USER (\S+)$/m.exec(asked.output)?.[1] : undefined;
    if (!user || !chosen) return "Whaleshark cannot reach Linux on this computer.";
    this.#store.write({ systems: [...this.#store.read().systems, chosen] });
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
      return "Another program in Linux uses the port that Whaleshark needs for phones. Restart Windows, then try again.";
    return "Linux could not get an SSH server for phones. Check that this computer is online, then try again.";
  }

  #notReady(): string | undefined {
    if (!this.#connected()) return "The server on this computer is not connected.";
    if (!this.#options.connection.openPhones)
      return "The server on this computer is older than this app. Update it, then try again.";
  }

  /** What has to be asked before `prepare`. Changes nothing. */
  async needs(): Promise<DoorNeeds> {
    const notReady = this.#notReady();
    if (notReady) return { message: notReady };
    const facts = await this.#read();
    if (!facts) return { message: unread };
    const message = unheeded(facts);
    if (message) return { message };
    const network = keptOut(facts, this.#addresses(await firstAddress()));
    return {
      permission: !hasRules(facts),
      ...(facts.blocked && { blocked: true }),
      ...(network && { network }),
    };
  }

  /** Gets everything ready for a code, and keeps the door open until `done`. */
  async prepare(agreement: DoorAgreement = {}): Promise<DoorReply> {
    this.#showing = true;
    let ready = false;
    try {
      const reply = await this.#queue(() => this.#prepare(agreement));
      ready = "door" in reply;
      return reply;
    } finally {
      this.#show({ step: undefined });
      if (!ready) this.done();
    }
  }

  /** Lets this version in as the version before it was, for the networks that `state.renew` names. */
  renew(): Promise<RuleReply> {
    return this.#queue(async () => {
      const { firewall, log } = this.#options;
      const { renew } = this.state;
      if (!renew) return { ok: true };
      const allowed = await firewall.allow({ networks: renew.networks, unblock: false });
      log(`The rule of the firewall for phones, after an update: ${allowed}`);
      if (allowed === "refused")
        return {
          ok: false,
          message:
            "Windows did not get permission, so phones still cannot connect. Try again and press Yes when Windows asks.",
        };
      await this.#apply();
      return this.state.renew ? { ok: false, message: notAdded } : { ok: true };
    });
  }

  /** Keeps the networks of this kind out again. The other rules stay. */
  stopAllowing(network: OpenNetwork): Promise<RuleReply> {
    return this.#queue(async () => {
      const { firewall, log } = this.#options;
      const facts = await this.#read();
      if (!facts) return { ok: false, message: unread };
      if (!facts.rules[network]) return { ok: true };
      const networks = openNetworks.filter((kind) => kind !== network && facts.rules[kind]);
      const allowed = await firewall.allow({ networks, unblock: false });
      log(`The rule of the firewall for ${network} networks, taken back: ${allowed}`);
      if (allowed === "refused")
        return {
          ok: false,
          message:
            "Windows did not get permission, so nothing was changed. Try again and press Yes when Windows asks.",
        };
      await (this.#wanted() ? this.#apply() : this.#read());
      return this.state.agreed?.includes(network)
        ? { ok: false, message: "Windows did not remove the rule. Try again." }
        : { ok: true };
    });
  }

  /** The person does not want to be asked again for this version. */
  later(): void {
    const { renew } = this.state;
    if (!renew) return;
    this.#store.write({ later: this.#options.program });
    this.#show({ renew: { ...renew, later: true } });
  }

  async #allow({
    network,
    unblock = false,
  }: DoorAgreement): Promise<FirewallFacts | { message: string }> {
    const { firewall, log } = this.#options;
    const facts = await this.#read();
    if (!facts) return { message: unread };
    const message = unheeded(facts);
    if (message) return { message };
    if (facts.blocked && !unblock)
      return {
        message:
          "Windows has a rule that blocks Whaleshark, so nothing was changed. Try again to turn it off.",
      };
    if (hasRules(facts) && (!network || facts.rules[network])) return facts;
    this.#show({ step: "permission" });
    const allowed = await firewall.allow({
      networks: openNetworks.filter((kind) => kind === network || facts.rules[kind]),
      unblock,
    });
    log(`The rule of the firewall for phones: ${allowed}`);
    if (allowed === "refused")
      return {
        message:
          "Windows did not get permission, so nothing was changed and phones cannot connect. Try again and press Yes when Windows asks. On a computer from work, ask the people who manage it.",
      };
    const after = allowed === "done" ? await this.#read() : undefined;
    if (!after || !hasRules(after))
      return {
        message: notAdded,
      };
    return after;
  }

  async #prepare(agreement: DoorAgreement): Promise<DoorReply> {
    const notReady = this.#notReady();
    if (notReady) return { message: notReady };
    const facts = await this.#allow(agreement);
    if ("message" in facts) return facts;
    const all = this.#addresses(await firstAddress());
    const addresses = all.filter((address) => lets(facts, address));
    if (!addresses.length)
      return {
        message: all.length
          ? "Phones in this network may not connect, because Windows does not count it as private. Allow it here, or connect this computer and the phone to Tailscale."
          : "This computer is on no network that a phone can reach. Connect it to your network or to Tailscale, then try again.",
      };
    if (!this.#showing) return { message: "The code was closed." };
    this.#show({ step: "linux" });
    const problem = await this.#install();
    if (problem) return { message: problem };
    if (!this.#wanted()) return { message: "The connection to the server on this computer ended." };
    this.#show({ step: "check" });
    const state = await this.#door.open();
    if (state !== "open") return { message: this.#doorProblem(state) };
    if (!(await answers(addresses[0]!.address, this.#port)))
      return {
        message:
          "The SSH server in Linux did not answer through this computer. Restart Windows, then try again.",
      };
    this.#seen = JSON.stringify(this.#addresses());
    await this.#tellDoor(facts);
    const others = facts.others.map((name) => plainText(name)).join(", ");
    return {
      door: {
        port: this.#port,
        addresses: addresses.map(({ address, tailnet }) => ({ address, tailnet })),
      },
      ...(others && {
        note: `This computer also has a firewall from another maker (${others}). If the phone cannot connect, allow Whaleshark there.`,
      }),
    };
  }

  /** The code is no longer shown. */
  done(): void {
    this.#showing = false;
    this.#settle();
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#retry);
    clearInterval(this.#timer);
    for (const stop of this.#stop) stop();
    this.#listeners.clear();
    this.#door.close();
  }
}

/**
 * Whether an SSH server answers at this computer's own address. Windows does not ask its firewall
 * about a connection from the same computer, so this says nothing about the rules.
 */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(answerMs, () => done(false));
    socket.once("error", () => done(false));
    socket.once("close", () => done(false));
    // The door ends a connection that says nothing.
    socket.write("SSH-2.0-Whaleshark\r\n");
    let text = "";
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("latin1");
      if (text.length >= 8) done(text.startsWith("SSH-2.0-"));
    });
  });
}
