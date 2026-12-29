import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  maxComputerAddresses,
  type HubLink,
  type HubNotice,
  type Notification,
  type ParsedParams,
} from "@whaleshark/protocol";
import { keptWays, leadsElsewhere, sameWay, wayKey } from "../../../../packages/ways/src/ways.ts";
import { readJsonFile, writeJsonFile } from "../dictation/json-file.ts";
import type { Directory } from "../directory.ts";
import { isSystemError, osReason } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import { ownNetwork } from "../phones/addresses.ts";
import { publicKeyOf } from "../phones/key-lines.ts";
import { hubChanged } from "../record/hub.ts";
import type { SessionClock } from "../timeline.ts";
import {
  deliver as deliverOverSsh,
  keyFile,
  knownHosts,
  knownHostsFile,
  type Delivery,
  type Way,
  type WayToHub,
} from "./courier.ts";
import { stands, subjectOf, withWords } from "./notice.ts";
import { Outbox } from "./outbox.ts";
import { linkProblem } from "./problems.ts";

/** How often a pause looks whether the hub may be back within reach. */
export const lookMs = 20_000;
/** Lets the title and the text of a session arrive before its notice leaves. */
const gatherMs = 1000;
const second = 1000;
const minute = 60 * second;
export const retryMs = [5, 15, 60, 5 * 60, 15 * 60, 30 * 60].map((seconds) => seconds * second);

function pauseMs(failures: number): number {
  return retryMs[Math.min(failures, retryMs.length) - 1]!;
}

/** The most addresses to keep of what the hub tells. Those of joining stay beside them. */
const maxTold = 4;

type Address = Way["addresses"][number];

/** The way that an app gave, and what this computer learned of it since. */
interface KeptWay extends Way {
  /** Where the hub said it can be reached. */
  told?: Address[];
  /** Where the hub was last. */
  last?: Address;
}

export interface MemberOptions {
  db: DatabaseSync;
  dataDir: string;
  directory: Directory;
  clock: SessionClock;
  log: (line: string) => void;
  /** Takes the notices of this computer while it is the hub itself. */
  takeOwn: (notices: readonly HubNotice[]) => void;
  automationName: (id: string) => string | undefined;
  changed: () => void;
  deliver?: typeof deliverOverSsh;
  /** Differs after the computer's own addresses changed. */
  network?: () => string;
  /** Whether an address that the hub told can be another computer. */
  leadsElsewhere?: (address: Address) => boolean;
}

/** The part of a computer that hands its notices to the hub. */
export class Member {
  readonly #options: MemberOptions;
  readonly #outbox: Outbox;
  readonly #folder: string;
  readonly #leavingFolder: string;
  readonly #leaving = new Set<AbortController>();
  #hub: string | null = null;
  #isHub = false;
  #key: string | undefined;
  #way: KeptWay | undefined;
  #making: Promise<string> | undefined;
  #last: { delivery: Delivery; at: number } | undefined;
  #timer: unknown;
  #failures = 0;
  /** Set while the hub has to be tried, also without a notice. */
  #untested = false;
  #running: AbortController | undefined;
  #started = false;

  constructor(options: MemberOptions) {
    this.#options = options;
    this.#folder = join(options.dataDir, "hub");
    this.#leavingFolder = join(options.dataDir, "hub-withdrawals");
    this.#outbox = new Outbox(options.db);
    options.directory.observeSessions({
      log: options.log,
      changed: (_previous, { id }) => this.#check(subjectOf({ session: id })),
      removed: (id) => this.#check(subjectOf({ session: id })),
      scheduleChanged: (_previous, { id }) => this.#check(subjectOf({ schedule: id })),
    });
  }

  /** `isHub`: the chosen hub is this computer. */
  use(hub: string | null, isHub: boolean): void {
    const row = this.#options.db.prepare("SELECT hub, key, way FROM hub_link").get();
    this.#isHub = isHub;
    if (row?.hub === hub) {
      if (this.#hub === hub) return;
      this.#hub = hub;
      this.#key = row.key === null ? undefined : String(row.key);
      this.#way = row.way === null ? undefined : (JSON.parse(String(row.way)) as KeptWay);
      this.#untested = this.#way !== undefined;
      return;
    }
    this.#cancel();
    this.#forget();
    this.#hub = hub;
    if (hub === null) this.#outbox.clear();
    else {
      this.#outbox.startOver();
      this.#save();
    }
    if (this.#started) this.#soon();
  }

  /** Call it once the directory holds every session and automation. */
  start(): void {
    this.#started = true;
    if (existsSync(this.#leavingFolder))
      for (const name of readdirSync(this.#leavingFolder))
        this.#withdraw(join(this.#leavingFolder, name));
    for (const subject of this.#outbox.standing.keys()) this.#check(subject);
    this.#soon();
  }

  withdrawDevices() {
    const way = this.way;
    if (!way || !this.#hasKeyFile()) return;
    const folder = join(this.#leavingFolder, randomUUID());
    mkdirSync(this.#leavingFolder, { recursive: true, mode: 0o700 });
    writeJsonFile(join(this.#folder, "way.json"), { user: way.user, addresses: way.addresses });
    renameSync(this.#folder, folder);
    this.#withdraw(folder);
  }

  #withdraw(folder: string) {
    const { clock, deliver = deliverOverSsh, log } = this.#options;
    const leaving = new AbortController();
    this.#leaving.add(leaving);
    let failures = 0;
    let timer: unknown;
    leaving.signal.addEventListener("abort", () => clock.clearTimeout(timer));
    const attempt = async () => {
      try {
        const way = readJsonFile(join(folder, "way.json")) as Pick<Way, "user" | "addresses">;
        let confirmed = false;
        const state = await deliver(
          {
            ...way,
            folder,
            devices: () => {
              confirmed = true;
            },
          },
          [],
          leaving.signal,
          { on: false, applied: 0, elsewhere: [], description: null },
        );
        if (leaving.signal.aborted) return;
        if (confirmed || state === "gone" || state === "refused") {
          rmSync(folder, { recursive: true, force: true });
          this.#leaving.delete(leaving);
          return;
        }
      } catch (error) {
        if (leaving.signal.aborted) return;
        log(`Could not withdraw this computer from the hub: ${osReason(error)}`);
      }
      failures++;
      timer = clock.setTimeout(() => void attempt(), pauseMs(failures));
    };
    void attempt();
  }

  stop(): void {
    for (const leaving of this.#leaving) leaving.abort();
    this.#leaving.clear();
    this.#started = false;
    this.#cancel();
  }

  /** How this computer reaches the hub with its own key, once it joined. */
  get way(): WayToHub | undefined {
    const way = this.#isHub ? undefined : this.#way;
    if (!way) return undefined;
    return {
      user: way.user,
      addresses: this.#addressesOf(way),
      folder: this.#folder,
      worked: (at) => this.#worked(way, at),
      told: (addresses) => this.#told(way, addresses),
    };
  }

  /** The address that worked last comes first. */
  #addressesOf({ addresses, told = [], last }: KeptWay): Address[] {
    const all = [...told.filter((one) => this.#leadsElsewhere(one)), ...addresses];
    const isLast = (one: Address) => sameWay(one, last);
    const sorted = [...all.filter(isLast), ...all.filter((one) => !isLast(one))];
    return [...new Map(sorted.map((one) => [wayKey(one), one])).values()];
  }

  #leadsElsewhere(address: Address): boolean {
    const accepts = this.#options.leadsElsewhere;
    return accepts ? accepts(address) : leadsElsewhere(address, networkInterfaces());
  }

  /** A hub that is at another address than before is asked soon where else it can be reached. */
  #worked(way: KeptWay, address: Address): void {
    if (way !== this.#way || sameWay(this.#addressesOf(way)[0], address)) return;
    way.last = address;
    this.#save();
    if (this.#running) return;
    this.#untested = true;
    this.#soon();
  }

  #told(way: KeptWay, addresses: Address[]): void {
    if (way !== this.#way) return;
    const accepts = (one: Address) => this.#leadsElsewhere(one);
    const told = keptWays(addresses, way.told ?? [], accepts, maxTold);
    if (JSON.stringify(told) === JSON.stringify(way.told ?? [])) return;
    way.told = told;
    this.#save();
  }

  get link(): HubLink | undefined {
    if (this.#hub === null || this.#isHub) return undefined;
    const link = { ...(this.#key && { key: this.#key }) };
    if (!this.#last) return { ...link, state: "new" };
    const { delivery, at } = this.#last;
    if (delivery === "taken") return { ...link, state: "reached", at };
    if (delivery === "blocked") return { ...link, state: "new", ...linkProblem(delivery, []) };
    return {
      ...link,
      state: delivery === "gone" || delivery === "refused" ? "refused" : "failed",
      at,
      ...linkProblem(delivery, this.#way ? this.#addressesOf(this.#way) : []),
    };
  }

  made(notice: Notification): void {
    if (this.#hub === null) return;
    this.#outbox.add(notice, this.#options.clock.now());
    this.#soon();
  }

  async key(hub: string): Promise<string> {
    this.#checkHub(hub);
    if (this.#key && this.#hasKeyFile()) return this.#key;
    this.#making ??= this.#makeKey().finally(() => {
      this.#making = undefined;
    });
    const key = await this.#making;
    this.#checkHub(hub);
    return key;
  }

  join({ hub, user, addresses, hostKeys }: ParsedParams<"hub.join">): void {
    this.#checkHub(hub);
    if (!this.#key)
      throw new MethodError(errorCode.notAllowed, "This computer has no key for the hub yet.");
    const all = [...addresses, ...(this.#way?.addresses ?? [])];
    const named = new Map(all.map((one) => [`${one.address} ${one.port}`, one]));
    this.#cancel();
    this.#way = { user, hostKeys, addresses: [...named.values()].slice(0, maxComputerAddresses) };
    writeFileSync(join(this.#folder, knownHostsFile), knownHosts(this.#way), { mode: 0o600 });
    this.#save();
    this.#failures = 0;
    this.#untested = true;
    this.#wait(0);
  }

  #checkHub(hub: string): void {
    if (this.#hub !== hub || this.#isHub)
      throw new MethodError(errorCode.notAllowed, "Another hub is chosen on this computer.");
  }

  answered(session: string, request: string): void {
    const subject = subjectOf({ session });
    if (this.#outbox.standing.get(subject)?.request?.id === request) this.#end(subject);
  }

  quieted(mission: string): void {
    const { directory } = this.#options;
    for (const [subject, { session }] of this.#outbox.standing)
      if (session && directory.get("session", session)?.data.mission?.id === mission)
        this.#end(subject);
  }

  #check(subject: string): void {
    const notice = this.#started && this.#outbox.standing.get(subject);
    if (!notice || stands(notice, this.#options.directory, this.#options.clock.now())) return;
    this.#end(subject);
  }

  #end(subject: string): void {
    this.#outbox.end(subject, this.#options.clock.now());
    this.#soon();
  }

  /** Sends what waits in a moment, unless the last try failed just now. */
  #soon(): void {
    if (!this.#started || this.#running || !this.#hasWork()) return;
    const since = this.#last ? this.#options.clock.now() - this.#last.at : Infinity;
    if (this.#failures > 0 && since < minute) {
      if (this.#timer === undefined) this.#rest(pauseMs(this.#failures));
      return;
    }
    this.#wait(gatherMs);
  }

  #hasWork(): boolean {
    if (this.#isHub) return this.#outbox.waits;
    return this.#way !== undefined && (this.#untested || this.#outbox.waits);
  }

  #wait(ms: number): void {
    this.#options.clock.clearTimeout(this.#timer);
    this.#timer = this.#options.clock.setTimeout(() => {
      this.#timer = undefined;
      this.#send().catch((error: unknown) => {
        this.#options.log(`Could not hand notices to the hub: ${osReason(error)}`);
        if (!this.#started || this.#timer !== undefined) return;
        this.#failures++;
        this.#rest(pauseMs(this.#failures));
      });
    }, ms);
  }

  /** Waits before the next try, but not on after a sleep or in a new network. */
  #rest(ms: number): void {
    const { clock, network = ownNetwork } = this.#options;
    const from = { at: clock.now(), network: network() };
    if (ms <= lookMs) return this.#wait(ms);
    this.#timer = clock.setTimeout(() => {
      const passed = clock.now() - from.at;
      if (passed <= 2 * lookMs && network() === from.network) return this.#rest(ms - passed);
      this.#failures = 0;
      this.#wait(second);
    }, lookMs);
  }

  #cancel(): void {
    this.#options.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#running?.abort();
    this.#running = undefined;
  }

  async #send(): Promise<void> {
    if (this.#running || !this.#started || !this.#hasWork()) return;
    const { clock, directory, log, takeOwn, automationName } = this.#options;
    const waiting = this.#outbox.next(clock.now());
    const notices = waiting.map(({ notice, ended }): HubNotice => {
      const { id, session, schedule, guest, change } = notice;
      return ended
        ? { id, session, schedule, guest, change, ended: true }
        : withWords(notice, directory, automationName);
    });
    if (this.#isHub) {
      takeOwn(notices);
      this.#outbox.taken(waiting);
      this.#soon();
      return;
    }
    const { way } = this;
    if (!way || (!notices.length && !this.#untested)) return;
    const running = new AbortController();
    this.#running = running;
    let delivery: Delivery;
    try {
      const send = this.#options.deliver ?? deliverOverSsh;
      delivery = await send(way, notices, running.signal);
    } catch (error) {
      if (running.signal.aborted) return;
      log(`Could not hand notices to the hub: ${osReason(error)}`);
      delivery = "failed";
    }
    if (running.signal.aborted) return;
    this.#running = undefined;
    if (this.#last?.delivery !== delivery) {
      log(`Handing notices to the hub: ${delivery}`);
      hubChanged("notices", delivery);
    }
    this.#last = { delivery, at: clock.now() };
    if (delivery === "taken") {
      this.#failures = 0;
      this.#untested = false;
      this.#outbox.taken(waiting);
      this.#soon();
    } else {
      this.#failures++;
      this.#untested = delivery !== "gone" && delivery !== "refused";
      if (this.#hasWork()) this.#rest(pauseMs(this.#failures));
    }
    this.#options.changed();
  }

  #hasKeyFile(): boolean {
    try {
      return readFileSync(join(this.#folder, keyFile)).length > 0;
    } catch {
      return false;
    }
  }

  async #makeKey(): Promise<string> {
    const hub = this.#hub;
    this.#cancel();
    rmSync(this.#folder, { recursive: true, force: true });
    mkdirSync(this.#folder, { mode: 0o700 });
    const args = ["-q", "-t", "ed25519", "-N", "", "-C", "whaleshark-hub", "-f", keyFile];
    await new Promise<void>((resolve, reject) => {
      execFile("ssh-keygen", args, { cwd: this.#folder, timeout: minute }, (error) => {
        if (!error) resolve();
        else if (isSystemError(error) && error.code === "ENOENT")
          reject(new MethodError(errorCode.failed, linkProblem("no-program", []).message));
        else reject(new MethodError(errorCode.failed, "This computer could not make a key."));
      });
    });
    if (hub !== this.#hub) {
      rmSync(this.#folder, { recursive: true, force: true });
      throw new MethodError(errorCode.superseded, "Another hub was chosen.");
    }
    const [, encoded] = readFileSync(join(this.#folder, `${keyFile}.pub`), "utf8").split(" ");
    const key = publicKeyOf(encoded!);
    this.#key = key;
    this.#way = undefined;
    this.#last = undefined;
    this.#save();
    this.#options.changed();
    return key;
  }

  #save(): void {
    this.#options.db
      .prepare("INSERT OR REPLACE INTO hub_link (only, hub, key, way) VALUES (1, ?, ?, ?)")
      .run(this.#hub, this.#key ?? null, this.#way ? JSON.stringify(this.#way) : null);
  }

  #forget(): void {
    this.#key = undefined;
    this.#way = undefined;
    this.#last = undefined;
    this.#failures = 0;
    this.#untested = false;
    this.#options.db.exec("DELETE FROM hub_link");
    rmSync(this.#folder, { recursive: true, force: true });
  }
}
