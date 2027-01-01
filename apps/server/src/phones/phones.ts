import type { BuiltInSsh } from "./built-in-ssh.ts";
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
import {
  AuthorizedKeys,
  type KeyStore,
  KeysFileError,
  type AuthorizedKeysOptions,
} from "./authorized-keys.ts";
import { computerName, pairingCode, phoneNumber, validUser } from "./code.ts";
import {
  encodedKey,
  instanceOf,
  publicKeyOf,
  pairLineText,
  phoneLineText,
  type OwnLine,
} from "./key-lines.ts";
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

interface DeviceConnection {
  withdraw: () => void;
  cut: () => void | Promise<void>;
}

interface Connected {
  key: string;
  connections: Set<DeviceConnection>;
}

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
  builtInSsh?: BuiltInSsh;
  /** The folder that holds the `.ssh` of the account the server runs as. */
  home: string;
  uid: number | undefined;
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
  grantedByHub?: () => ReadonlyMap<string, "phone" | "computer">;
  #options: PhonesOptions;
  #ssh: Ssh;
  #user: string;
  #instance: string;
  #keys: KeyStore;
  #notes: PhoneNotes;
  #pairings = new Map<number, Pairing>();
  #lastNumber = 0;
  #open = new Map<string, Connected>();
  #unfinished = new Map<string, string>();
  #followers = new Set<(phones: PairedPhone[]) => void>();

  constructor(options: PhonesOptions) {
    this.#options = options;
    this.#ssh = options.ssh ?? systemSsh;
    this.#user = options.user ?? userInfo().username;
    this.#instance = instanceOf(options.dataDir);
    if (options.builtInSsh) this.#keys = options.builtInSsh.keys;
    else {
      if (options.uid === undefined) throw new Error("Account SSH needs a user ID.");
      this.#keys = new AuthorizedKeys({
        home: options.home,
        uid: options.uid,
        instance: this.#instance,
        step: options.keysStep,
      });
    }
    this.#notes = new PhoneNotes(options.dataDir, options.log);
  }

  /** Removes the one-time keys that a server which ended badly left behind. */
  start(): void {
    if (this.#options.builtInSsh) return;
    this.#keys.removePartials();
    this.#removeOnce();
  }

  stop(): void {
    for (const pairing of this.#pairings.values()) this.#end(pairing, "closed");
  }

  #phones(): PairedPhone[] {
    const hub = this.grantedByHub?.();
    const connected = new Set(Array.from(this.#open.values(), (entry) => entry.key));
    return this.#keys
      .read()
      .own.filter(({ kind }) => kind === "phone")
      .map(({ id, key }) => {
        const note = this.#notes.get(id);
        const publicKey = publicKeyOf(key);
        const grant = hub?.get(publicKey);
        const device = note?.device ?? grant;
        return {
          id,
          name: note?.name ?? unnamedPhone,
          addedAt: note?.addedAt ?? null,
          lastConnectedAt: note?.lastConnectedAt ?? null,
          connected: connected.has(key),
          key: publicKey,
          ...(grant && { byHub: true }),
          ...(device && { device }),
        };
      });
  }

  currentId(phone: string | undefined, listed: PairedPhone[]) {
    if (phone === undefined) return null;
    const entry = this.#open.get(phone);
    if (!entry || listed.some((line) => line.id === phone)) return phone;
    const key = publicKeyOf(entry.key);
    return listed.find((line) => line.key === key)?.id ?? phone;
  }

  hubChanged() {
    this.#changed();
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
    if (this.#options.builtInSsh)
      return {
        state: "unavailable",
        reason: "code-unavailable",
        message: "Adding a phone by code is not available yet on Windows.",
      };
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
      if (pairing.stop.signal.aborted)
        throw new MethodError(errorCode.superseded, "The code was closed.");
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
      id = this.#admit(key, name, "replace", by);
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
      const id = this.#admit(Buffer.from(key, "base64"), phoneName(name), "keep", by, fromHub);
      this.#changed();
      return { state: "let-in", id };
    } catch (error) {
      if (!(error instanceof KeysFileError)) throw error;
      return { state: "failed", message: error.message };
    }
  }

  #admit(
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
      add: this.#options.builtInSsh ? { kind: "phone", id, key: encoded } : phoneLineText(id, key),
    });
    const previous = before[0] && this.#notes.get(before[0].id);
    for (const phone of before) this.#notes.delete(phone.id);
    this.#notes.set(id, {
      name,
      addedAt: this.#options.clock.now(),
      lastConnectedAt: previous?.lastConnectedAt ?? null,
      ...(previous?.device && { device: previous.device }),
    });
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
  connected(
    id: string,
    cut: DeviceConnection["cut"],
    withdraw = () => {},
  ): (() => void) | undefined {
    const line = this.#line(id);
    if (!line) return undefined;
    const open: Connected = this.#open.get(id) ?? { key: line.key, connections: new Set() };
    if (open.key !== line.key) return undefined;
    const connection = { cut, withdraw };
    open.connections.add(connection);
    this.#open.set(id, open);
    this.#connectedNow(id);
    for (const pairing of this.#pairings.values())
      if (pairing.letIn?.phone === id)
        this.#finish(pairing, { state: "connected", name: pairing.letIn.name });
    this.#changed();
    return () => {
      open.connections.delete(connection);
      if (!open.connections.size && this.#open.get(id) === open) this.#open.delete(id);
      const current = this.#line(id, open.key);
      if (current) this.#connectedNow(current.id);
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

  #line(id: string, key?: string) {
    try {
      const phones = this.#keys.read().own.filter((line) => line.kind === "phone");
      return phones.find((line) => line.id === id) ?? phones.find((line) => line.key === key);
    } catch (error) {
      if (error instanceof KeysFileError) return undefined;
      throw error;
    }
  }

  #callerKey(phones: OwnLine[], phone: string | undefined) {
    if (phone === undefined) return undefined;
    const sameId = phones.filter((line) => line.id === phone);
    const key = this.#open.get(phone)?.key ?? sameId[0]?.key;
    if (!key || sameId.some((line) => line.key !== key) || !phones.some((line) => line.key === key))
      throw new MethodError(
        errorCode.notAllowed,
        "Cannot identify this pairing safely. Reconnect and try again.",
      );
    return key;
  }

  #includeConnections(
    disconnect: Map<string, string>,
    matches: (id: string, key: string) => boolean,
  ) {
    for (const [id, { key }] of this.#open) if (matches(id, key)) disconnect.set(id, key);
    for (const [id, key] of this.#unfinished) if (matches(id, key)) disconnect.set(id, key);
  }

  async signOutOthers({ phone }: Pick<Call, "phone">): Promise<Result<"phones.signOutOthers">> {
    const disconnect = new Map<string, string>();
    let removed = 0;
    let keptByHub = 0;
    let keyElsewhere = false;
    try {
      const hub = this.grantedByHub?.();
      this.#keys.change(({ own, hasElsewhere }) => {
        const phones = own.filter((line) => line.kind === "phone");
        const caller = this.#callerKey(phones, phone);
        const keep = (key: string) => key === caller || hub?.has(publicKeyOf(key));
        disconnect.clear();
        keptByHub = 0;
        for (const line of phones) {
          if (line.key === caller) continue;
          if (keep(line.key)) keptByHub++;
          else disconnect.set(line.id, line.key);
        }
        removed = disconnect.size;
        this.#includeConnections(disconnect, (_, key) => !keep(key));
        keyElsewhere = [...disconnect.values()].some(hasElsewhere);
        return {
          remove: (line) => line.kind === "pair" || (line.kind === "phone" && !keep(line.key)),
        };
      });
    } catch (error) {
      throw keysFailure(error);
    }
    for (const pairing of this.#pairings.values()) {
      if (!pairing.letIn) this.#answerPhone(pairing, "expired");
      this.#tell(pairing, { state: "expired" });
      this.#close(pairing, true);
    }
    await this.#endConnections(disconnect);
    return { removed, keyElsewhere, keptByHub };
  }

  /** The keys also on lines written by hand, after taking away all our device lines for these keys. */
  async removeKeys(keys: string[]): Promise<string[]> {
    if (!keys.length) return [];
    const encoded = new Map(keys.map((key) => [encodedKey(Buffer.from(key, "base64")), key]));
    const disconnect = new Map<string, string>();
    let elsewhere: string[] = [];
    try {
      this.#keys.change(({ own, hasElsewhere }) => {
        const remove = (line: OwnLine) => line.kind === "phone" && encoded.has(line.key);
        disconnect.clear();
        for (const line of own) if (remove(line)) disconnect.set(line.id, line.key);
        this.#includeConnections(disconnect, (_, key) => encoded.has(key));
        elsewhere = [...encoded].filter(([ssh]) => hasElsewhere(ssh)).map(([, key]) => key);
        return { remove };
      });
    } catch (error) {
      throw keysFailure(error);
    }
    await this.#endConnections(disconnect);
    return elsewhere;
  }

  async remove(
    { id }: ParsedParams<"phones.remove">,
    call?: Pick<Call, "phone">,
  ): Promise<Result<"phones.remove">> {
    let keyElsewhere = false;
    const disconnect = new Map<string, string>();
    try {
      this.#keys.change(({ own, hasElsewhere }) => {
        const phones = own.filter((line) => line.kind === "phone");
        const key =
          phones.find((line) => line.id === id)?.key ??
          this.#unfinished.get(id) ??
          this.#open.get(id)?.key;
        disconnect.clear();
        if (key) {
          if (call && this.#callerKey(phones, call.phone) === key)
            throw new MethodError(
              errorCode.notAllowed,
              "You cannot remove this device's current pairing.",
            );
          if (call && this.grantedByHub?.().has(publicKeyOf(key)))
            throw new MethodError(
              errorCode.notAllowed,
              "Remove this device from the hub to end its access.",
            );
          disconnect.set(id, key);
          this.#includeConnections(
            disconnect,
            (other, value) => value === key && !phones.some((line) => line.id === other),
          );
        }
        keyElsewhere = key !== undefined && hasElsewhere(key);
        return { remove: (item) => item.kind === "phone" && item.id === id };
      });
    } catch (error) {
      throw keysFailure(
        error,
        this.#options.builtInSsh
          ? ""
          : `Remove the line that ends in whaleshark-phone-${id} by hand.`,
      );
    }
    await this.#endConnections(disconnect);
    return { keyElsewhere };
  }

  async #endConnections(removed: Map<string, string>) {
    if (!removed.size) return;
    const ids = new Set(removed.keys());
    let failed = false;
    const problem = (error: unknown) => {
      failed = true;
      this.#options.log(`Could not close a device connection: ${osReason(error)}`);
    };
    for (const id of ids) {
      this.#notes.delete(id);
      for (const connection of this.#open.get(id)?.connections ?? []) {
        try {
          connection.withdraw();
        } catch (error) {
          problem(error);
        }
      }
    }
    this.#changed();
    try {
      const close = async () => {
        await Promise.all(Array.from(ids, (id) => this.#cutConnections(id, problem)));
      };
      if (this.#options.builtInSsh || this.#options.uid === undefined) await close();
      else await endSshSessions(ids, this.#options.uid, close);
    } catch (error) {
      failed = true;
      this.#options.log(`Could not end the SSH connections of a device: ${osReason(error)}`);
    }
    for (const [id, key] of removed) {
      if (failed) this.#unfinished.set(id, key);
      else this.#unfinished.delete(id);
      this.#options.log(`Removed a phone, ${id}`);
    }
    if (failed)
      throw new MethodError(
        errorCode.notAllowed,
        "The pairing was removed, but some connections may still be open. Try again.",
      );
  }

  async #cutConnections(id: string, problem: (error: unknown) => void) {
    const open = this.#open.get(id);
    if (!open) return;
    const close = async (connection: DeviceConnection) => {
      try {
        await connection.cut();
        open.connections.delete(connection);
      } catch (error) {
        problem(error);
      }
    };
    await Promise.all(Array.from(open.connections, close));
    if (!open.connections.size && this.#open.get(id) === open) this.#open.delete(id);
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

  #close(pairing: Pairing, codesRemoved = false): void {
    if (!this.#pairings.delete(pairing.number)) return;
    this.#options.clock.clearTimeout(pairing.timer);
    pairing.stop.abort();
    if (!codesRemoved && pairing.once && !pairing.asked) this.#removeOnce(pairing.once.id);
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
