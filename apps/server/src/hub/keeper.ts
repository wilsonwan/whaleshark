import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  hubNoticeSchema,
  maxHubMembers,
  type HubMember,
  type HubState,
  type KeptHubNotice,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { newEpoch } from "../directory.ts";
import { osReason } from "../exit.ts";
import type { GuestNotice } from "../guests/own-copy.ts";
import { MethodError } from "../method-error.ts";
import { AuthorizedKeys, type KeyStore, KeysFileError } from "../phones/authorized-keys.ts";
import { computerName } from "../phones/code.ts";
import { encodedKey, computerLineText, instanceOf, type OwnLine } from "../phones/key-lines.ts";
import type { PhonesOptions } from "../phones/phones.ts";
import { hubTakeCommand } from "../phones/program.ts";
import type { SessionClock } from "../timeline.ts";
import type { AdmitProblem } from "./admit-problems.ts";
import { findOwnSsh, noAddress } from "./own-ssh.ts";
import { HubNotices } from "./notices.ts";

/** A person sees them on a page, so more than this many are no use. */
const maxRemoved = 100;

type Follower = {
  notices(notices: KeptHubNotice[]): void;
  gone(): void;
};
type Admitted = Result<"hub.admit">;

export interface KeeperOptions {
  db: DatabaseSync;
  dataDir: string;
  uid: number | undefined;
  clock: SessionClock;
  log: (line: string) => void;
  displayName: () => string | undefined;
  /** Without it no other computer can join. */
  account: Pick<PhonesOptions, "home" | "program" | "ssh" | "user" | "builtInSsh"> | undefined;
  /** Why no other computer can join, for a person. */
  closed: string | undefined;
  changed: () => void;
  /** Hears of a computer that was removed, before anything else happens to it. */
  removed: (computer: string) => void;
  /** What to tell of the guest link of this hub that uses a loan of that computer, once. */
  guestNotice: (computer: string, loan: string) => GuestNotice | undefined;
}

/** The hub: the computers that joined, with a line for each in `authorized_keys`, and their notices. */
export class Keeper {
  readonly epoch = newEpoch();
  readonly #options: KeeperOptions;
  readonly #instance: string;
  readonly #keys: KeyStore | undefined;
  readonly #notices: HubNotices;
  readonly #followers = new Set<Follower>();
  readonly #stop = new AbortController();
  #isHub = false;
  #generation = 0;
  #problem: string | undefined;
  #admitting: Promise<unknown> = Promise.resolve();

  constructor(options: KeeperOptions) {
    this.#options = options;
    this.#instance = instanceOf(options.dataDir);
    this.#keys =
      options.account?.builtInSsh?.keys ??
      (options.account && options.uid !== undefined
        ? new AuthorizedKeys({
            home: options.account.home,
            uid: options.uid,
            instance: this.#instance,
          })
        : undefined);
    if (options.account?.builtInSsh)
      options.account.builtInSsh.member = (id, key) => this.#allows(id, key);
    this.#notices = new HubNotices(options.db, options.clock);
  }

  /** Takes the role on, or gives it up with every line, computer and notice. */
  use(isHub: boolean): void {
    if (this.#isHub !== isHub) this.#generation++;
    this.#isHub = isHub;
    if (!isHub) this.#options.account?.builtInSsh?.recheck();
    this.#problem = undefined;
    if (isHub) {
      this.#matchLines();
      this.#notices.expire();
      return;
    }
    this.#notices.clear();
    try {
      this.#keys?.change({ remove: ({ kind }) => kind === "hub" });
      this.#options.db.exec("DELETE FROM hub_members");
    } catch (error) {
      if (!(error instanceof KeysFileError)) throw error;
      if (this.#members().length) {
        this.#problem = `The keys of the computers that joined are still on this computer. ${error.message}`;
        this.#options.log(`The keys of computers were not removed: ${error.message}`);
      }
    }
    for (const follower of this.#followers) follower.gone();
    this.#followers.clear();
  }

  stop(): void {
    this.#stop.abort();
    this.#options.account?.builtInSsh?.recheck();
    this.#notices.stop();
  }

  get state(): Pick<HubState, "members" | "removed" | "problem"> {
    const removed = this.#options.db
      .prepare("SELECT computer, name FROM hub_removed ORDER BY at")
      .all()
      .map(({ computer, name }) => ({ computer: String(computer), name: String(name) }));
    return {
      removed,
      ...(this.#problem && { problem: this.#problem }),
      ...(this.#isHub && { members: this.#members() }),
    };
  }

  follow(after: ParsedParams<"hub.follow">["after"], follower: Follower) {
    this.checkHub();
    this.#followers.add(follower);
    const from = after?.epoch === this.epoch ? after.seq : 0;
    return {
      result: { epoch: this.epoch, notices: this.#notices.after(from), seq: this.#notices.seq },
      unsubscribe: () => {
        this.#followers.delete(follower);
      },
    };
  }

  /** Keeps the notices of a computer that is known to have sent them. */
  take(computer: string, notices: readonly unknown[]): void {
    const kept = this.#notices.keep(computer, notices);
    if (kept.length) for (const follower of this.#followers) follower.notices(kept);
  }

  #allows(id: string, key: string) {
    if (this.#stop.signal.aborted || !this.#isHub || this.#options.closed !== undefined)
      return false;
    const rows = this.#options.db
      .prepare("SELECT line,key FROM hub_members WHERE line = ? OR key = ?")
      .all(id, key);
    return rows.length === 1 && rows[0]?.line === id && rows[0]?.key === key;
  }

  /** The computer whose line this is, while it is one of this hub. */
  computerOf(line: string): string | undefined {
    const row = this.#options.db
      .prepare("SELECT computer FROM hub_members WHERE line = ?")
      .get(line);
    return this.#isHub && row && this.#hasLine(line) ? String(row.computer) : undefined;
  }

  isMember(computer: string): boolean {
    return this.#isHub && this.#lineOf(computer) !== undefined;
  }

  get isHub(): boolean {
    return this.#isHub;
  }

  /**
   * Keeps notices under the computer whose line it is, whatever they say. Of guests a computer can
   * say only that a link was made to what it lends, and the hub puts that in its own words. Only
   * the hub itself shares MCP servers.
   */
  takeFrom({ member: line, notices }: ParsedParams<"hub.take">): Result<"hub.take"> {
    const computer = this.computerOf(line);
    if (computer === undefined) return { state: "gone" };
    this.#options.db
      .prepare("UPDATE hub_members SET last_at = ? WHERE computer = ?")
      .run(this.#options.clock.now(), computer);
    this.take(
      computer,
      notices.flatMap((each) => {
        if (typeof each !== "object" || each === null) return [each];
        if ("cause" in each && each.cause === "mcp-shared") return [];
        if (!("guest" in each)) return [each];
        const { data } = hubNoticeSchema.safeParse(each);
        if (!data || "ended" in data || data.cause !== "guest-link" || !data.guest) return [];
        const told = this.#options.guestNotice(computer, data.guest);
        return told ? [{ id: data.id, at: data.at, request: null, ...told }] : [];
      }),
    );
    this.#options.changed();
    return { state: "taken" };
  }

  /** One after the other, so that two apps that add the same computer leave one line. */
  admit(params: ParsedParams<"hub.admit">): Promise<Admitted> {
    const generation = this.#generation;
    const admitted = this.#admitting.then(() => {
      this.#checkGeneration(generation);
      return this.#admit(params);
    });
    this.#admitting = admitted.catch(() => {});
    return admitted;
  }

  remove({ computer, name }: ParsedParams<"hub.remove">): void {
    const { log, changed } = this.#options;
    const line = this.#lineOf(computer);
    this.#noteRemoved(computer, name);
    changed();
    if (line === undefined) return;
    try {
      this.#keys?.change({ remove: ({ kind, id }) => kind === "hub" && id === line });
    } catch (error) {
      if (!(error instanceof KeysFileError)) throw error;
      if (this.#options.account?.builtInSsh)
        throw new MethodError(errorCode.notAllowed, error.message);
      throw new MethodError(
        errorCode.notAllowed,
        `The hub stopped accepting notices from ${name}, but could not remove its key. ${error.message} On the hub, open ~/.ssh/authorized_keys and remove only the line that ends in ${line}.`,
      );
    }
    log(`Removed the computer ${computer} from the hub`);
  }

  #noteRemoved(computer: string, name: string): void {
    const { db, clock } = this.#options;
    db.prepare("DELETE FROM hub_members WHERE computer = ?").run(computer);
    this.#options.removed(computer);
    this.#notices.drop(computer);
    db.prepare("INSERT OR REPLACE INTO hub_removed (computer, name, at) VALUES (?, ?, ?)").run(
      computer,
      name,
      clock.now(),
    );
    db.prepare(
      "DELETE FROM hub_removed WHERE computer IN (SELECT computer FROM hub_removed ORDER BY at DESC LIMIT -1 OFFSET ?)",
    ).run(maxRemoved);
  }

  checkHub(): void {
    if (!this.#isHub) throw new MethodError(errorCode.notAllowed, "This computer is not the hub.");
  }

  #members(): HubMember[] {
    return this.#options.db
      .prepare("SELECT * FROM hub_members ORDER BY added_at, computer")
      .all()
      .map((row) => ({
        computer: String(row.computer),
        name: String(row.name),
        key: String(row.key),
        addedAt: Number(row.added_at),
        lastAt: row.last_at === null ? null : Number(row.last_at),
      }));
  }

  #lineOf(computer: string): string | undefined {
    const row = this.#options.db
      .prepare("SELECT line FROM hub_members WHERE computer = ?")
      .get(computer);
    return row && String(row.line);
  }

  #ownLines(): OwnLine[] {
    return this.#keys?.read().own.filter(({ kind }) => kind === "hub") ?? [];
  }

  #hasLine(line: string): boolean {
    try {
      return this.#ownLines().some(({ id }) => id === line);
    } catch (error) {
      if (error instanceof KeysFileError) return false;
      throw error;
    }
  }

  #isRemoved(computer: string): boolean {
    return !!this.#options.db.prepare("SELECT 1 FROM hub_removed WHERE computer = ?").get(computer);
  }

  async #admit(params: ParsedParams<"hub.admit">): Promise<Admitted> {
    const { computer, name, again } = params;
    if (this.#isRemoved(computer)) {
      if (!again) return { state: "removed" };
      this.#options.db.prepare("DELETE FROM hub_removed WHERE computer = ?").run(computer);
      this.#options.changed();
    }
    try {
      const admitted = await this.#letIn(params);
      if ("message" in admitted) return { state: "failed", ...admitted };
      this.#options.log(`Added the computer ${computer} to the hub`);
      this.#options.changed();
      return { state: "admitted", ...admitted };
    } catch (error) {
      if (error instanceof KeysFileError || error instanceof RangeError)
        return { state: "failed", message: error.message };
      if (error instanceof MethodError) throw error;
      this.#options.log(`Could not add ${computer} to the hub: ${osReason(error)}`);
      return { state: "failed", message: `The hub could not add ${name}. Try again.` };
    }
  }

  async #letIn({
    computer,
    name,
    key,
  }: ParsedParams<"hub.admit">): Promise<
    AdmitProblem | Pick<Extract<Admitted, { state: "admitted" }>, "user" | "addresses">
  > {
    const { account, closed, db, clock, displayName } = this.#options;
    if (closed !== undefined) return { message: closed };
    if (!account || !this.#keys) return { message: "Other computers cannot join this one." };
    const members = this.#members();
    const others = members.filter((member) => member.computer !== computer);
    if (others.length >= maxHubMembers)
      return { message: `This hub already has ${maxHubMembers} computers. Remove one first.` };
    if (others.some((member) => member.key === key))
      return { message: `Another computer of this hub uses the key of ${name}.` };

    const generation = this.#generation;
    const { signal } = this.#stop;
    const hubName = computerName(hostname(), displayName());
    const found = await findOwnSsh(account, hubName, signal);
    if ("message" in found) return found;
    const { user, addresses, accepts } = found;
    if (!addresses.length) return noAddress(account, hubName);

    this.#checkStill(computer, generation);
    const known = members.find((member) => member.computer === computer);
    const before = this.#lineOf(computer);
    if (known?.key === key && before !== undefined && this.#hasLine(before)) {
      db.prepare("UPDATE hub_members SET name = ? WHERE computer = ?").run(name, computer);
      return { user, addresses };
    }
    const id = randomBytes(16).toString("hex");
    const publicKey = Buffer.from(key, "base64");
    const line: OwnLine | string = account.builtInSsh
      ? { kind: "hub", id, key: encodedKey(publicKey) }
      : computerLineText({
          kind: "hub",
          id,
          instance: this.#instance,
          publicKey,
          command: hubTakeCommand(account.program(), id),
        });
    const remove = (other: string) => (one: OwnLine) => one.kind === "hub" && one.id === other;
    this.#keys.change({
      remove: (one) => one.kind === "hub" && one.key === encodedKey(publicKey),
      add: line,
    });
    let isIn = false;
    try {
      const refused = await accepts(line);
      if (refused) return refused;
      this.#checkStill(computer, generation);
      if (!this.#hasLine(id))
        throw new MethodError(errorCode.superseded, "The hub line was removed. Try again.");
      const now = clock.now();
      db.prepare(
        "INSERT OR REPLACE INTO hub_members (computer, line, name, key, added_at, last_at) VALUES (?, ?, ?, ?, ?, NULL)",
      ).run(computer, id, name, key, now);
      isIn = true;
    } finally {
      if (!isIn) this.#keys.change({ remove: remove(id) });
      else if (before !== undefined) this.#keys.change({ remove: remove(before) });
    }
    return { user, addresses };
  }

  #checkGeneration(generation: number): void {
    this.checkHub();
    if (generation !== this.#generation)
      throw new MethodError(errorCode.superseded, "The hub changed. Try again.");
  }

  /** The person can turn the hub off, or remove the computer, while it is being added. */
  #checkStill(computer: string, generation: number): void {
    this.#checkGeneration(generation);
    if (this.#isRemoved(computer))
      throw new MethodError(errorCode.superseded, "The computer was removed from the hub.");
  }

  /**
   * Makes the lines and the computers match after a start. Whoever deleted a line by hand removed
   * that computer.
   */
  #matchLines(): void {
    const { account, log } = this.#options;
    if (!this.#keys || !account) return;
    try {
      const lines = new Map(this.#ownLines().map((line) => [line.id, line]));
      for (const member of this.#members()) {
        const id = this.#lineOf(member.computer)!;
        const line = lines.get(id);
        lines.delete(id);
        const publicKey = Buffer.from(member.key, "base64");
        if (line?.key !== encodedKey(publicKey)) {
          this.#noteRemoved(member.computer, member.name);
          if (line) lines.set(id, line);
          continue;
        }
        if (account.builtInSsh) continue;
        const command = hubTakeCommand(account.program(), id);
        if (line.command === command) continue;
        this.#keys.change({
          remove: (one) => one.kind === "hub" && one.id === id,
          add: computerLineText({ kind: "hub", id, instance: this.#instance, publicKey, command }),
        });
      }
      if (lines.size)
        this.#keys.change({ remove: ({ kind, id }) => kind === "hub" && lines.has(id) });
    } catch (error) {
      if (!(error instanceof KeysFileError || error instanceof RangeError)) throw error;
      log(`The keys of the computers on this hub were not checked: ${error.message}`);
    }
  }
}
