import { generateKeyPairSync, randomBytes } from "node:crypto";
import { hostname, userInfo } from "node:os";
import {
  androidAppName,
  errorCode,
  maxPhones,
  pairingLifetimeMs,
  phoneSshPort,
  type PairedPhone,
  type PairingChange,
  type ParsedParams,
  type PhoneAnswer,
  type Result,
} from "@whaleshark/protocol";
import type { Transfers } from "../connection.ts";
import { deviceLetIn, type ChangeNotice } from "../notifications/changes.ts";
import { osReason } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import type { SessionClock } from "../timeline.ts";
import { AuthorizedKeys, KeysFileError, type AuthorizedKeysOptions } from "./authorized-keys.ts";
import { computerName, pairingCode, phoneNumber, validUser } from "./code.ts";
import { encodedKey, instanceOf, publicKeyOf, pairLineText, phoneLineText } from "./key-lines.ts";
import { pairCommand, type PhoneProgram } from "./program.ts";
import {
  blockedNow,
  doorRefused,
  keyRefused,
  keysOff,
  noDoor,
  noSsh,
  type Refusal,
} from "./problems.ts";
import { outsideAddress } from "./outside.ts";
import { phoneName, unnamedPhone } from "./phone-name.ts";
import { systemSsh, type Ssh } from "./ssh.ts";
import { endSshSessions } from "./ssh-sessions.ts";
import { PhoneNotes } from "./store.ts";

/** How long a phone that was let in has to connect before the server stops waiting for it. */
const connectWaitMs = 60_000;
const maxPairings = 8;

type Peer = Pick<Call, "transfers" | "sendEvent">;

interface Pairing {
  number: number;
  owner: Peer;
  stop: AbortController;
  timer?: unknown;
  /** Set once the one-time key works. */
  once?: { id: string; publicKey: Buffer; ends: number };
  asked?: { peer: Peer; key: Buffer; name: string };
  letIn?: { phone: string; name: string };
}

export interface PhonesOptions {
  /** The folder that holds the `.ssh` of the account the server runs as. */
  home: string;
  uid: number;
  dataDir: string;
  program: () => PhoneProgram;
  clock: SessionClock;
  log: (line: string) => void;
  displayName: () => string | undefined;
  ssh?: Ssh;
  user?: string;
  keysStep?: AuthorizedKeysOptions["step"];
  notify: (notice: ChangeNotice) => void;
}

export class Phones {
  removedByHub?: (key: string) => boolean;
  #options: PhonesOptions;
  #ssh: Ssh;
  #user: string;
  #instance: string;
  #keys: AuthorizedKeys;
  #notes: PhoneNotes;
  #pairings = new Map<number, Pairing>();
  #lastNumber = 0;
  readonly #replaced = new Map<string, string>();
  #open = new Map<string, Set<() => void>>();
  #followers = new Set<(phones: PairedPhone[]) => void>();

  constructor(options: PhonesOptions) {
    this.#options = options;
    this.#ssh = options.ssh ?? systemSsh;
    this.#user = options.user ?? userInfo().username;
    this.#instance = instanceOf(options.dataDir);
    this.#keys = new AuthorizedKeys({
      home: options.home,
      uid: options.uid,
      instance: this.#instance,
      step: options.keysStep,
    });
    this.#notes = new PhoneNotes(options.dataDir, options.log);
  }

  /** Removes the one-time keys that a server which ended badly left behind. */
  start(): void {
    this.#keys.removePartials();
    this.#removeOnce();
  }

  stop(): void {
    for (const pairing of this.#pairings.values()) this.#end(pairing, "closed");
  }

  #phones(): PairedPhone[] {
    return this.#keys
      .read()
      .own.filter(({ kind }) => kind === "phone")
      .map(({ id, key }) => {
        const note = this.#notes.get(id);
        return {
          id,
          name: note?.name ?? unnamedPhone,
          addedAt: note?.addedAt ?? null,
          lastConnectedAt: note?.lastConnectedAt ?? null,
          connected: this.#open.has(id),
          key: publicKeyOf(key),
          ...(note?.device && { device: note.device }),
        };
      });
  }

  list(): Result<"phones.subscribe"> {
    try {
      return { phones: this.#phones() };
    } catch (error) {
      throw keysFailure(error);
    }
  }

  follow(changed: (phones: PairedPhone[]) => void): () => void {
    this.#followers.add(changed);
    return () => {
      this.#followers.delete(changed);
    };
  }

  #changed(): void {
    if (this.#followers.size === 0) return;
    let phones: PairedPhone[];
    try {
      phones = this.#phones();
    } catch (error) {
      if (error instanceof KeysFileError) return;
      throw error;
    }
    for (const follower of this.#followers) follower(phones);
  }

  /** Ends what a closed connection had open. */
  disconnected(transfers: Transfers): void {
    for (const pairing of this.#pairings.values()) {
      if (pairing.owner.transfers === transfers) this.#end(pairing, "closed");
      else if (pairing.asked?.peer.transfers === transfers && !pairing.letIn) {
        pairing.asked = undefined;
        this.#finish(pairing, { state: "left" });
      }
    }
  }

  async pair(params: ParsedParams<"phones.pair">, call: Peer): Promise<Result<"phones.pair">> {
    for (const pairing of this.#pairings.values())
      if (pairing.owner.transfers === call.transfers) this.#end(pairing, "closed");
    if (this.#pairings.size >= maxPairings)
      throw new MethodError(errorCode.busy, "Too many codes are open on this server.");
    const pairing: Pairing = {
      number: ++this.#lastNumber,
      owner: { transfers: call.transfers, sendEvent: call.sendEvent },
      stop: new AbortController(),
    };
    this.#pairings.set(pairing.number, pairing);
    try {
      const made = await this.#make(pairing, params);
      if (pairing.stop.signal.aborted)
        throw new MethodError(errorCode.superseded, "The code was closed.");
      if ("reason" in made) {
        this.#end(pairing, "closed");
        return { state: "unavailable", ...made };
      }
      return made;
    } catch (error) {
      this.#end(pairing, "closed");
      if (error instanceof KeysFileError)
        return { state: "unavailable", reason: "keys-file", message: error.message };
      throw error;
    }
  }

  async #make(
    pairing: Pairing,
    { port: asked, reached, door }: ParsedParams<"phones.pair">,
  ): Promise<Refusal | Extract<Result<"phones.pair">, { state: "code" }>> {
    const { signal } = pairing.stop;
    const name = computerName(hostname(), this.#options.displayName());
    const user = this.#user;
    if (!validUser(user))
      return { reason: "user", message: `A code cannot hold the user name ${user}.` };
    const port = door ? phoneSshPort : asked;
    const server = await this.#ssh.find(port, signal);
    if (!server) return door ? noDoor(name) : noSsh(name, port);
    if (server === "blocked") return blockedNow(name);
    if (!server.software.startsWith("OpenSSH_"))
      return {
        reason: "not-openssh",
        message: `The SSH server on ${name} is not OpenSSH, so Whaleshark cannot let a phone in.`,
      };
    const own = await this.#ssh.scan(server, signal);
    if (own === "missing")
      return {
        reason: "missing",
        message: `The ssh-keyscan program is missing on ${name}. Install the OpenSSH client there.`,
      };
    if (!own.length) return blockedNow(name);
    const local = door
      ? door.addresses.map((address) => ({ ...address, port: door.port, keys: own }))
      : await this.#ssh.reachable(server.port, signal);
    const outside = reached && !door ? outsideAddress(reached, local, own) : [];
    const [tailnet, rest] = [
      local.filter(({ tailnet: is }) => is),
      local.filter(({ tailnet: is }) => !is),
    ];
    const reachable = [...tailnet, ...outside, ...rest];
    if (!reachable.length)
      return {
        reason: "no-address",
        message: `${name} has no address that a phone can reach over SSH. Connect it to your network or to Tailscale, then try again.`,
      };

    const { publicKey, seed } = oneTimeKey();
    let code: ReturnType<typeof pairingCode>;
    try {
      code = pairingCode({ name, user }, reachable, seed);
    } finally {
      seed.fill(0);
    }
    if (!code)
      return {
        reason: "too-large",
        message: `The host keys of ${name} are too large for a code.`,
      };
    signal.throwIfAborted();
    const id = randomBytes(16).toString("hex");
    const ends = this.#options.clock.now() + pairingLifetimeMs;
    const line = pairLineText({
      id,
      instance: this.#instance,
      publicKey,
      command: pairCommand(this.#options.program(), id),
      expires: await this.#ssh.expiry(server, ends + 999),
    });
    signal.throwIfAborted();
    this.#keys.change({ add: line });
    pairing.once = { id, publicKey, ends };
    const taken = await this.#ssh.accepts(server, own, user, line, signal);
    if (taken === "no-keys") return keysOff(name);
    if (taken === "refused")
      return door ? doorRefused(name) : keyRefused(name, user, this.#options.home);
    signal.throwIfAborted();
    const expiresInMs = Math.max(0, ends - this.#options.clock.now());
    this.#wait(pairing, expiresInMs, () => this.#expire(pairing));
    return { state: "code", pairing: pairing.number, name, user, ...code, expiresInMs };
  }

  #wait(pairing: Pairing, ms: number, work: () => void): void {
    this.#options.clock.clearTimeout(pairing.timer);
    pairing.timer = this.#options.clock.setTimeout(work, ms);
  }

  #expire(pairing: Pairing): void {
    this.#answerPhone(pairing, "expired");
    this.#finish(pairing, { state: "expired" });
  }

  ask(params: ParsedParams<"phones.ask">, call: Peer): Result<"phones.ask"> {
    const pairing = [...this.#pairings.values()].find(({ once }) => once?.id === params.pairing);
    if (!pairing?.once || pairing.asked) return { state: "used" };
    if (this.#options.clock.now() >= pairing.once.ends) {
      this.#expire(pairing);
      return { state: "used" };
    }
    const key = Buffer.from(params.key, "base64");
    const name = phoneName(params.name);
    pairing.asked = {
      peer: { transfers: call.transfers, sendEvent: call.sendEvent },
      key,
      name,
    };
    this.#removeOnce(pairing.once.id);
    this.#wait(pairing, pairingLifetimeMs, () => this.#expire(pairing));
    this.#tell(pairing, {
      state: "asked",
      name,
      number: phoneNumber(pairing.once.publicKey, key),
    });
    return { state: "waiting" };
  }

  answer({ pairing: number, letIn, by }: ParsedParams<"phones.answer">, call: Peer): void {
    const pairing = this.#owned(number, call);
    if (!pairing?.asked || pairing.letIn)
      throw new MethodError(errorCode.requestClosed, "The phone is no longer waiting.");
    if (!letIn) return this.#end(pairing, "refused");
    const { key, name } = pairing.asked;
    let id: string;
    try {
      id = this.#add(key, name, "replace", by);
    } catch (error) {
      if (!(error instanceof KeysFileError)) throw error;
      this.#answerPhone(pairing, "failed");
      this.#finish(pairing, { state: "failed", message: error.message });
      return;
    }
    pairing.letIn = { phone: id, name };
    this.#answerPhone(pairing, "let-in");
    this.#tell(pairing, { state: "let-in", name });
    this.#changed();
    this.#wait(pairing, connectWaitMs, () => this.#end(pairing, "closed"));
  }

  /** Lets a device in that a person answered on another device, which is connected here. */
  letIn(
    { key, name, by }: ParsedParams<"phones.letIn">,
    fromHub?: (id: string) => void,
  ): Result<"phones.letIn"> {
    try {
      const id = this.#add(Buffer.from(key, "base64"), phoneName(name), "keep", by, fromHub);
      this.#changed();
      return { state: "let-in", id };
    } catch (error) {
      if (!(error instanceof KeysFileError)) throw error;
      return { state: "failed", message: error.message };
    }
  }

  #add(
    key: Buffer,
    name: string,
    existing: "keep" | "replace",
    by: string | undefined,
    fromHub?: (id: string) => void,
  ): string {
    if (!fromHub && this.removedByHub?.(key.toString("base64")))
      throw new KeysFileError("Approve this device again on the hub first.");
    const encoded = encodedKey(key);
    const phones = this.#keys.read().own.filter(({ kind }) => kind === "phone");
    const before = phones.filter((phone) => phone.key === encoded);
    if (existing === "keep" && before[0]) return before[0].id;
    if (phones.length - before.length >= maxPhones)
      throw new KeysFileError(
        `This computer already lets in ${maxPhones} devices. Remove one first.`,
      );
    const id = randomBytes(16).toString("hex");
    fromHub?.(id);
    this.#keys.change({
      remove: (line) => line.kind === "phone" && line.key === encoded,
      add: phoneLineText(id, key),
    });
    for (const phone of before) {
      if (this.#open.has(phone.id)) this.#replaced.set(phone.id, encoded);
      this.#notes.delete(phone.id);
    }
    this.#notes.set(id, { name, addedAt: this.#options.clock.now(), lastConnectedAt: null });
    this.#options.log(`Let a device in, ${id}`);
    this.#options.notify(deviceLetIn(key.toString("base64"), name, by));
    return id;
  }

  cancel({ pairing }: ParsedParams<"phones.cancel">, call: Peer): void {
    const owned = this.#owned(pairing, call);
    if (owned) this.#end(owned, "closed");
  }

  arrived({ oneTimeKey: key }: ParsedParams<"phones.arrived">): void {
    const bytes = Buffer.from(key, "base64");
    for (const pairing of this.#pairings.values())
      if (!pairing.asked && pairing.once?.publicKey.equals(bytes))
        this.#finish(pairing, { state: "already" });
  }

  /**
   * A phone's connection, named by the id on its line in `authorized_keys`. Undefined when that
   * line is gone, else what to call when the connection ends.
   */
  connected(id: string, cut: () => void): (() => void) | undefined {
    if (!this.#isLetIn(id)) return undefined;
    const cuts = this.#open.get(id) ?? new Set();
    this.#open.set(id, cuts.add(cut));
    this.#connectedNow(id);
    for (const pairing of this.#pairings.values())
      if (pairing.letIn?.phone === id)
        this.#finish(pairing, { state: "connected", name: pairing.letIn.name });
    this.#changed();
    return () => {
      cuts.delete(cut);
      if (cuts.size === 0 && this.#open.get(id) === cuts) {
        this.#open.delete(id);
        this.#replaced.delete(id);
      }
      if (this.#isLetIn(id)) this.#connectedNow(id);
      this.#changed();
    };
  }

  #connectedNow(id: string): void {
    const now = this.#options.clock.now();
    const note = this.#notes.get(id) ?? { name: unnamedPhone, addedAt: now };
    this.#notes.set(id, { ...note, lastConnectedAt: now });
  }

  /** Notes which app connected over the line of `id`. */
  greeted(id: string, app: string | undefined): void {
    const note = this.#notes.get(id);
    const device = app === androidAppName ? "phone" : "computer";
    if (!note || note.device === device) return;
    this.#notes.set(id, { ...note, device });
    this.#changed();
  }

  introduce({ name: given }: ParsedParams<"phones.introduce">, { phone }: Pick<Call, "phone">) {
    const note = phone === undefined ? undefined : this.#notes.get(phone);
    if (phone === undefined || note?.name !== unnamedPhone) return;
    const name = phoneName(given);
    if (name === unnamedPhone) return;
    this.#notes.set(phone, { ...note, name });
    this.#changed();
  }

  #isLetIn(id: string): boolean {
    try {
      return this.#keys.read().own.some((line) => line.kind === "phone" && line.id === id);
    } catch (error) {
      if (error instanceof KeysFileError) return this.#notes.get(id) !== undefined;
      throw error;
    }
  }

  /** The keys also on lines written by hand, after taking away all our device lines for these keys. */
  async removeKeys(keys: string[]): Promise<string[]> {
    if (!keys.length) return [];
    const encoded = new Map(keys.map((key) => [encodedKey(Buffer.from(key, "base64")), key]));
    try {
      const { own, hasElsewhere } = this.#keys.read();
      const removed = own.filter((line) => line.kind === "phone" && encoded.has(line.key));
      if (removed.length) {
        this.#keys.change({ remove: (line) => line.kind === "phone" && encoded.has(line.key) });
      }
      const ids = removed.map((line) => line.id);
      for (const [id, key] of this.#replaced) if (encoded.has(key)) ids.push(id);
      await Promise.all(ids.map((id) => this.#endConnections(id)));
      return [...encoded].filter(([ssh]) => hasElsewhere(ssh)).map(([, key]) => key);
    } catch (error) {
      throw keysFailure(error);
    }
  }

  async remove({ id }: ParsedParams<"phones.remove">): Promise<Result<"phones.remove">> {
    let keyElsewhere = false;
    try {
      const { own, hasElsewhere } = this.#keys.read();
      const line = own.find((item) => item.kind === "phone" && item.id === id);
      this.#keys.change({ remove: (item) => item.kind === "phone" && item.id === id });
      keyElsewhere = line !== undefined && hasElsewhere(line.key);
    } catch (error) {
      throw keysFailure(error, `Remove the line that ends in whaleshark-phone-${id} by hand.`);
    }
    await this.#endConnections(id);
    return { keyElsewhere };
  }

  async #endConnections(id: string) {
    this.#notes.delete(id);
    try {
      await endSshSessions(id, this.#options.uid);
    } catch (error) {
      this.#options.log(`Could not end the SSH connections of the phone ${id}: ${osReason(error)}`);
    }
    for (const cut of this.#open.get(id) ?? []) cut();
    this.#options.log(`Removed a phone, ${id}`);
    this.#changed();
  }

  #owned(number: number, call: Peer): Pairing | undefined {
    const pairing = this.#pairings.get(number);
    return pairing?.owner.transfers === call.transfers ? pairing : undefined;
  }

  #tell(pairing: Pairing, change: PairingChange): void {
    pairing.owner.sendEvent("phones.pairing", { pairing: pairing.number, change });
  }

  #answerPhone(pairing: Pairing, answer: PhoneAnswer): void {
    pairing.asked?.peer.sendEvent("phones.answered", { answer });
  }

  #finish(pairing: Pairing, change: PairingChange): void {
    this.#tell(pairing, change);
    this.#close(pairing);
  }

  #end(pairing: Pairing, answer: PhoneAnswer): void {
    if (!this.#pairings.has(pairing.number)) return;
    if (!pairing.letIn) this.#answerPhone(pairing, answer);
    this.#close(pairing);
  }

  #close(pairing: Pairing): void {
    if (!this.#pairings.delete(pairing.number)) return;
    this.#options.clock.clearTimeout(pairing.timer);
    pairing.stop.abort();
    if (pairing.once && !pairing.asked) this.#removeOnce(pairing.once.id);
  }

  /** Every one-time key of this server without an id. */
  #removeOnce(id?: string): void {
    try {
      this.#keys.change({
        remove: (line) => line.kind === "pair" && (id === undefined || line.id === id),
      });
    } catch (error) {
      if (!(error instanceof KeysFileError)) throw error;
      this.#options.log(`A one-time key was not removed: ${error.message}`);
    }
  }
}

function keysFailure(error: unknown, advice = ""): unknown {
  return error instanceof KeysFileError
    ? new MethodError(errorCode.notAllowed, `${error.message} ${advice}`.trim())
    : error;
}

function oneTimeKey(): { publicKey: Buffer; seed: Buffer } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { x } = publicKey.export({ format: "jwk" });
  const { d } = privateKey.export({ format: "jwk" });
  return { publicKey: Buffer.from(x!, "base64url"), seed: Buffer.from(d!, "base64url") };
}
