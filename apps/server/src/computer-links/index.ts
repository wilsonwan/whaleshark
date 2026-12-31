import { folderMode, fileMode } from "../private-files.ts";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import {
  errorCode,
  maxHubMembers,
  readAwaySession,
  type ComputerLinks as LinksState,
  type ForwardRequest,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { keptWays, leadsElsewhere, sameWay, wayKey } from "../../../../packages/ways/src/ways.ts";
import { isSystemError, osReason } from "../exit.ts";
import {
  generateKey,
  keyFile,
  knownHosts,
  knownHostsFile,
  type startSsh,
  type WayToHub,
} from "../hub/courier.ts";
import { findOwnSsh, type Account } from "../hub/own-ssh.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers } from "../methods.ts";
import { ownNetwork } from "../phones/addresses.ts";
import { AuthorizedKeys, type KeyStore, KeysFileError } from "../phones/authorized-keys.ts";
import { computerName } from "../phones/code.ts";
import {
  computerLineText,
  encodedKey,
  instanceOf,
  publicKeyOf,
  type OwnLine,
} from "../phones/key-lines.ts";
import { linkTakeCommand } from "../phones/program.ts";
import type { SessionClock } from "../timeline.ts";
import { runsInWsl } from "../wsl.ts";
import type { AwayWork as SessionsAway } from "../sessions.ts";
import type { ToolComputers } from "../tools/session-tools.ts";
import type { ToolSessions } from "../tools/catalogue.ts";
import { agentsBySize, type Described } from "./describe.ts";
import { AwayWork, type AwayWorkOptions, type LinkedComputer } from "./away-work.ts";
import { HubWay } from "./hub-way.ts";
import { PeerLine } from "./peer-line.ts";
import { NowhereError } from "./sharing.ts";
import { LinkStore, type From, type To } from "./store.ts";
import type { MoveStream } from "./move-stream.ts";
import { Taker } from "./taker.ts";
import { Visitors, type VisitorsOptions } from "./visitors.ts";
import { inWindows, otherHome, peerProblem } from "./words.ts";

type LinkHandlers = Pick<Handlers, Extract<keyof Handlers, `computerLinks.${string}`>>;
type Admitted = Result<"computerLinks.admit">;
type Chosen = Result<"computerLinks.choose">;

type Address = WayToHub["addresses"][number];

/** How long a person's app waits for one answer about room. It asks again. */
export const personMs = 8000;
/** The app starts the session itself. Until then it counts as an agent on the chosen computer. */
const beginsWithinMs = 30_000;
/** The most addresses to keep of what a computer tells. Those of joining stay beside them. */
const maxTold = 4;

/** What the links need of the hub. */
export interface HubForLinks {
  readonly id: string | null;
  readonly isHub: boolean;
  way: () => WayToHub | undefined;
  /** Leads a stream to the SSH server of a computer that joined, while this one is the hub. */
  connect: (computer: string, request: ForwardRequest) => void;
}

/** What the links need of the sessions. */
export type LinkedWork = Omit<AwayWorkOptions, "clock" | "log" | "linked" | "here" | "shares"> &
  Omit<
    VisitorsOptions,
    "clock" | "log" | "conversation" | "most" | "isLinked" | "send" | "sessions"
  > & {
    toolSessions: () => ToolSessions;
    observe: (changed: Visitors["changed"]) => void;
  };

export interface ComputerLinksOptions {
  moves?: {
    receive: (computer: string, stream: MoveStream) => Promise<void>;
    changed: () => void;
    ready: () => boolean;
  };
  id: string;
  dataDir: string;
  uid: number | undefined;
  clock: SessionClock;
  log: (line: string) => void;
  hub: HubForLinks;
  displayName: () => string | undefined;
  /** Where this computer can be reached now. */
  addresses: () => Promise<Address[]>;
  leadsElsewhere?: ((address: Address) => boolean) | undefined;
  work: LinkedWork;
  account: Account | undefined;
  inWsl?: boolean | undefined;
  network?: (() => string) | undefined;
  start?: typeof startSsh | undefined;
  random?: (() => number) | undefined;
}

/**
 * Which computers of the hub the agents of this one may use, and which ones may use this one. Each
 * pair has a key of its own, which an app that is connected to both carries over.
 */
export class ComputerLinks {
  readonly #options: ComputerLinksOptions;
  readonly #store: LinkStore;
  readonly #keys: KeyStore | undefined;
  readonly #instance: string;
  readonly #closed: string | undefined;
  readonly #taker: Taker;
  readonly #hubWay: HubWay;
  readonly #visitors: Visitors;
  readonly #away: AwayWork;
  readonly #lines = new Map<string, PeerLine>();
  readonly #followers = new Set<(state: LinksState) => void>();
  readonly #stop = new AbortController();
  readonly #making = new Map<string, Promise<string>>();
  #admitting: Promise<unknown> = Promise.resolve();
  #problem: string | undefined;

  constructor(options: ComputerLinksOptions) {
    this.#options = options;
    const { account, dataDir, uid, clock, log, hub, start } = options;
    const isInWsl = options.inWsl ?? runsInWsl();
    this.#closed = isInWsl ? inWindows : account ? undefined : otherHome;
    this.#store = new LinkStore(dataDir, log);
    this.#instance = instanceOf(dataDir);
    this.#keys =
      account?.builtInSsh?.keys ??
      (account && uid !== undefined
        ? new AuthorizedKeys({ home: account.home, uid, instance: this.#instance })
        : undefined);
    if (account?.builtInSsh) account.builtInSsh.link = (id, key) => this.#allows(id, key);
    this.#hubWay = new HubWay({
      clock,
      way: hub.way,
      connect: () => (hub.isHub ? hub.connect : undefined),
      start,
    });
    this.#visitors = new Visitors({
      ...options.work,
      describe: () => this.#describe(),
      sessions: options.work.toolSessions,
      clock,
      log,
      most: () => this.#store.kept.most,
      isLinked: (computer) => this.#mayUseThis(computer),
      send: (computer, news) => this.#taker.tell(computer, news),
    });
    this.#away = new AwayWork({
      ...options.work,
      describe: () => this.#describe(),
      clock,
      log,
      linked: () => this.#linked(),
      here: () => ({
        computer: options.id,
        name: computerName(hostname(), options.displayName()),
      }),
      shares: () => !!this.#store.kept.shares,
    });
    this.#taker = new Taker({
      doors: account?.builtInSsh?.doors,
      ...(options.moves && { move: options.moves.receive, ready: options.moves.ready }),
      run: (computer, asked, signal) => this.#visitors.run(computer, asked, signal),
      modes: (computer, claims) => this.#visitors.modes(computer, claims),
      all: (computer) => this.#visitors.all(computer),
      dataDir,
      clock,
      log,
      computerOf: (line) => this.#computerOf(line),
      seen: (computer) => this.#seen(computer),
      addresses: options.addresses,
      ended: (computer) => this.#dropFrom(({ computer: other }) => other === computer),
    });
  }

  /** What the session tools of the agents here may use. */
  get computers(): ToolComputers {
    return this.#away;
  }

  /** What sessions of other computers may do with the ones here. */
  readonly awaySessions: SessionsAway = {
    caller: (id) =>
      readAwaySession(id)?.role === "from" ? this.#visitors.caller(id) : this.#away.caller(id),
    running: (starter) => this.#away.running(starter),
    modeChanged: (id) => this.#away.modeChanged(id),
  };

  async #describe(): Promise<Described> {
    const described = await this.#options.work.describe();
    const { turn = "normal", atOnce = agentsBySize() } = this.#store.kept;
    return { ...described, turn, atOnce };
  }

  #mayUseThis(computer: string): boolean {
    const { takes, from, hub } = this.#store.kept;
    return takes && hub === this.#options.hub.id && from.some((one) => one.computer === computer);
  }

  #linked(): LinkedComputer[] {
    return this.#store.kept.to.map(({ computer, name }) => {
      const line = this.#lines.get(computer);
      return { computer, name, line, message: peerProblem(line?.state ?? "new", name) };
    });
  }

  start(): void {
    this.#options.work.observe((previous, current) => this.#visitors.changed(previous, current));
    if (this.#options.uid === undefined) {
      const { takes, hub } = this.#store.kept;
      void this.#taker.open(takes && hub !== null && hub === this.#options.hub.id);
      return;
    }
    this.#matchLines();
    this.hubChanged();
    for (const to of this.#store.kept.to) this.#connect(to);
    void this.#taker.open(this.#store.kept.takes);
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    this.#options.account?.builtInSsh?.recheck();
    for (const line of this.#lines.values()) line.stop();
    this.#lines.clear();
    this.#away.stop();
    await this.#taker.open(false);
  }

  /** Links belong to one hub, and end with it. */
  hubChanged(): void {
    const { hub } = this.#store.kept;
    if (hub === null) return this.#changed();
    if (hub === this.#options.hub.id) return;
    this.#dropTo(() => true);
    this.#dropFrom(() => true);
    this.#store.clear();
    void this.#taker.open(false);
    this.#changed();
  }

  /** There may be another way to the hub. */
  hubJoined(): void {
    for (const line of this.#lines.values()) line.startOver();
  }

  /** The hub, which this computer is, let go of a computer. */
  computerRemoved(computer: string): void {
    this.#dropTo((to) => to.computer === computer);
    this.#dropFrom((from) => from.computer === computer);
  }

  #state(): LinksState {
    const { uses, takes, most, shares, turn, atOnce, to, from, out } = this.#store.kept;
    return {
      ...(most && { most }),
      shares: !!shares,
      turn: turn ?? "normal",
      atOnce: { ...(atOnce && { chosen: atOnce }), bySize: agentsBySize() },
      hub: this.#options.hub.id,
      uses,
      takes,
      ...(this.#closed && { closed: this.#closed }),
      to: to.map(({ computer, name, key }) => {
        const state = this.#lines.get(computer)?.state ?? "new";
        const message = peerProblem(state, name);
        return { computer, name, key, state, ...(message && { message }) };
      }),
      from: from.map(({ computer, name, key, lastAt }) => ({ computer, name, key, lastAt })),
      out,
      ...(this.#problem && { problem: this.#problem }),
    };
  }

  destination(computer: string) {
    const { uses, to, hub } = this.#store.kept;
    const line = this.#lines.get(computer);
    const peer = to.find((one) => one.computer === computer);
    if (!uses || !line || !peer || hub !== this.#options.hub.id) return;
    return { name: peer.name, supported: line.supportsMoves, transfer: line.transfer.bind(line) };
  }

  source(computer: string) {
    if (!this.#mayUseThis(computer)) return;
    const { from, most } = this.#store.kept;
    return { name: from.find((one) => one.computer === computer)!.name, most };
  }

  #changed(): void {
    this.#options.account?.builtInSsh?.recheck();
    this.#options.moves?.changed();
    if (!this.#followers.size) return;
    const state = this.#state();
    for (const follower of this.#followers) follower(state);
  }

  #checkHub(hub: string): void {
    if (hub !== this.#options.hub.id)
      throw new MethodError(errorCode.notAllowed, "Another hub is chosen on this computer.");
  }

  #checkOther(computer: string): void {
    if (computer === this.#options.id)
      throw new MethodError(errorCode.notAllowed, "A computer cannot be linked to itself.");
    if (this.#store.kept.out.includes(computer))
      throw new MethodError(errorCode.notAllowed, "A person ended the link to that computer.");
  }

  #checkUses(hub: string, computer: string): void {
    this.#checkHub(hub);
    this.#checkOther(computer);
    if (!this.#store.kept.uses)
      throw new MethodError(
        errorCode.notAllowed,
        "The agents of this computer may not use other computers.",
      );
  }

  #checkTakes(hub: string, computer: string): void {
    this.#checkHub(hub);
    this.#checkOther(computer);
    if (!this.#store.kept.takes)
      throw new MethodError(errorCode.notAllowed, "This computer takes no work from others.");
  }

  #switch({ hub, ...asked }: ParsedParams<"computerLinks.switch">): void {
    const { uses, takes, most, shares, turn, atOnce } = asked;
    if (uses === false) this.#dropTo(() => true);
    if (takes === false) this.#dropFrom(() => true);
    if (uses || takes || shares) this.#checkHub(hub);
    if (takes && this.#closed !== undefined)
      throw new MethodError(errorCode.notAllowed, this.#closed);
    const before = this.#store.kept.most;
    this.#store.change({
      hub: this.#options.hub.id,
      ...(uses !== undefined && { uses }),
      ...(takes !== undefined && { takes }),
      ...(most !== undefined && { most: most ?? undefined }),
      ...(shares !== undefined && { shares }),
      ...(turn !== undefined && { turn }),
      ...(atOnce !== undefined && { atOnce: atOnce ?? undefined }),
    });
    this.#visitors.limitChanged(before);
    void this.#taker.open(this.#store.kept.takes);
    this.#changed();
  }

  async #choose(params: ParsedParams<"computerLinks.choose">): Promise<Chosen> {
    const { hub, ticket, project: id, agent, among } = params;
    this.#checkHub(hub);
    if (!this.#store.kept.shares)
      throw new MethodError(errorCode.notAllowed, "This computer does not share its work.");
    const { work, clock } = this.#options;
    const project = await work.project(id);
    if (!project) throw new MethodError(errorCode.notFound, "No project has that id.");
    const wanted = { project: project.shared?.key, agent, among };
    const { sharing } = this.#away;
    try {
      const turn = await sharing.find(`person:${ticket}`, wanted, personMs, this.#stop.signal);
      if (!turn)
        throw new MethodError(
          errorCode.limitReached,
          "Too much work waits for a computer already.",
        );
      if ("place" in turn) return { state: "waiting", place: turn.place };
      const { computer, settled } = turn.found;
      clock.setTimeout(settled, beginsWithinMs);
      return { state: "chosen", computer };
    } catch (error) {
      if (error instanceof NowhereError) return { state: "none", message: error.message };
      throw error;
    }
  }

  // The computer whose agents ask.

  #folderOf = (computer: string) => join(this.#options.dataDir, "links", computer);

  async #key({ hub, computer }: ParsedParams<"computerLinks.key">): Promise<string> {
    this.#checkUses(hub, computer);
    const known = this.#store.kept.to.find((to) => to.computer === computer);
    if (known && hasFile(join(this.#folderOf(computer), keyFile))) return known.key;
    if (this.#store.kept.to.length >= maxHubMembers)
      throw new MethodError(errorCode.limitReached, "Too many computers are linked.");
    let making = this.#making.get(computer);
    if (!making) {
      making = this.#makeKey(hub, computer).finally(() => this.#making.delete(computer));
      this.#making.set(computer, making);
    }
    return making;
  }

  async #makeKey(hub: string, computer: string): Promise<string> {
    const folder = this.#folderOf(computer);
    this.#stopLine(computer);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: folderMode(folder) });
    try {
      await generateKey(folder, "whaleshark-link");
    } catch (error) {
      const missing = isSystemError(error) && error.code === "ENOENT";
      throw new MethodError(
        errorCode.failed,
        missing ? peerProblem("no-program", "")! : "This computer could not make a key.",
      );
    }
    try {
      this.#checkUses(hub, computer);
    } catch (error) {
      rmSync(folder, { recursive: true, force: true });
      throw error;
    }
    const [, encoded] = readFileSync(join(folder, `${keyFile}.pub`), "utf8").split(" ");
    const key = publicKeyOf(encoded!);
    const others = this.#store.kept.to.filter((to) => to.computer !== computer);
    this.#store.change({ to: [...others, { computer, name: "Computer", key }] });
    this.#changed();
    return key;
  }

  #join(params: ParsedParams<"computerLinks.join">): void {
    const { hub, computer, name, user, addresses, hostKeys } = params;
    this.#checkUses(hub, computer);
    const known = this.#store.kept.to.find((to) => to.computer === computer);
    if (!known)
      throw new MethodError(errorCode.notAllowed, "This computer has no key for that one yet.");
    const to: To = { ...known, name, way: { user, addresses, hostKeys } };
    this.#replaceTo(to);
    writeFileSync(join(this.#folderOf(computer), knownHostsFile), knownHosts({ hostKeys }), {
      mode: fileMode(join(this.#folderOf(computer), knownHostsFile)),
    });
    this.#connect(to);
    this.#changed();
  }

  #replaceTo(to: To): void {
    this.#store.change({
      to: this.#store.kept.to.map((one) => (one.computer === to.computer ? to : one)),
    });
  }

  #connect({ computer, way }: To): void {
    if (!way) return;
    this.#stopLine(computer);
    const { clock, log, network = ownNetwork, start, random } = this.#options;
    const addressesNow = () => this.#addressesOf(computer);
    const line = new PeerLine({
      computer,
      clock,
      log,
      way: {
        user: way.user,
        get addresses() {
          return addressesNow();
        },
        folder: this.#folderOf(computer),
        worked: (at) => this.#setWay(computer, { last: at }),
        told: (addresses) => this.#told(computer, addresses),
      },
      hubWay: this.#hubWay,
      network,
      changed: () => {
        this.#away.lineChanged(computer, line.state === "open", line.hasMoved);
        this.#changed();
      },
      said: (message) => this.#away.said(computer, message),
      ended: () => this.#dropTo((to) => to.computer === computer),
      start,
      random,
    });
    this.#lines.set(computer, line);
  }

  #setWay(computer: string, change: Partial<NonNullable<To["way"]>>): void {
    const to = this.#store.kept.to.find((one) => one.computer === computer);
    if (!to?.way) return;
    const way = { ...to.way, ...change };
    if (JSON.stringify(way) !== JSON.stringify(to.way)) this.#replaceTo({ ...to, way });
  }

  #leadsElsewhere = (address: Address): boolean =>
    this.#options.leadsElsewhere?.(address) ?? leadsElsewhere(address, networkInterfaces());

  #told(computer: string, addresses: Address[]): void {
    const before = this.#store.kept.to.find((one) => one.computer === computer)?.way?.told ?? [];
    this.#setWay(computer, { told: keptWays(addresses, before, this.#leadsElsewhere, maxTold) });
  }

  /** The address that worked last comes first. */
  #addressesOf(computer: string): Address[] {
    const way = this.#store.kept.to.find((one) => one.computer === computer)?.way;
    if (!way) return [];
    const all = [...(way.told ?? []).filter(this.#leadsElsewhere), ...way.addresses];
    const isLast = (one: Address) => sameWay(one, way.last);
    const sorted = [...all.filter(isLast), ...all.filter((one) => !isLast(one))];
    return [...new Map(sorted.map((one) => [wayKey(one), one])).values()];
  }

  #stopLine(computer: string, options?: { saysGoodbye: boolean }): void {
    this.#lines.get(computer)?.stop(options);
    this.#lines.delete(computer);
  }

  #dropTo(which: (to: To) => boolean): void {
    const gone = this.#store.kept.to.filter(which);
    if (!gone.length) return;
    for (const { computer } of gone) {
      this.#stopLine(computer, { saysGoodbye: true });
      rmSync(this.#folderOf(computer), { recursive: true, force: true });
      this.#options.log(`Ended the use of the computer ${computer}`);
    }
    this.#store.change({ to: this.#store.kept.to.filter((to) => !gone.includes(to)) });
    for (const { computer } of gone) this.#away.unlinked(computer);
    this.#changed();
  }

  // The computer that takes work.

  #allows(id: string, key: string) {
    const { from, hub, out } = this.#store.kept;
    const matches = from.filter((one) => one.line === id || one.key === key);
    const [known] = matches;
    return (
      !this.#stop.signal.aborted &&
      this.#closed === undefined &&
      hub !== null &&
      matches.length === 1 &&
      known?.line === id &&
      known.key === key &&
      !out.includes(known.computer) &&
      this.#mayUseThis(known.computer)
    );
  }

  #computerOf(line: string): string | undefined {
    const { takes, from, hub } = this.#store.kept;
    if (!takes || hub !== this.#options.hub.id) return undefined;
    const known = from.find((one) => one.line === line);
    return known && this.#hasLine(line) ? known.computer : undefined;
  }

  #seen(computer: string): void {
    const now = this.#options.clock.now();
    this.#store.change({
      from: this.#store.kept.from.map((one) =>
        one.computer === computer ? { ...one, lastAt: now } : one,
      ),
    });
    this.#changed();
  }

  /** One after the other, so that two apps that link the same computer leave one line. */
  #admit(params: ParsedParams<"computerLinks.admit">): Promise<Admitted> {
    const admitted = this.#admitting.then(() => this.#letIn(params));
    this.#admitting = admitted.catch(() => {});
    return admitted;
  }

  async #letIn(params: ParsedParams<"computerLinks.admit">): Promise<Admitted> {
    const { hub, computer, name, key } = params;
    this.#checkTakes(hub, computer);
    const { account, displayName, log } = this.#options;
    if (this.#closed !== undefined || !account || !this.#keys)
      return { state: "failed", message: this.#closed ?? otherHome };
    const { from } = this.#store.kept;
    const others = from.filter((one) => one.computer !== computer);
    if (others.length >= maxHubMembers)
      return { state: "failed", message: "This computer takes work from too many others." };
    if (others.some((one) => one.key === key))
      return { state: "failed", message: `Another computer uses the key of ${name}.` };
    const ownName = computerName(hostname(), displayName());
    const found = await findOwnSsh(account, ownName, this.#stop.signal, "it");
    if ("message" in found) return { state: "failed", ...found };
    this.#checkTakes(hub, computer);
    const { user, addresses, accepts } = found;
    const known = from.find((one) => one.computer === computer);
    if (known?.key === key && this.#hasLine(known.line))
      return { state: "admitted", user, addresses };

    const id = randomBytes(16).toString("hex");
    const publicKey = Buffer.from(key, "base64");
    let isIn = false;
    try {
      const line: OwnLine | string = account.builtInSsh
        ? { kind: "link", id, key: encodedKey(publicKey) }
        : computerLineText({
            kind: "link",
            id,
            instance: this.#instance,
            publicKey,
            command: linkTakeCommand(account.program(), id),
          });
      this.#keys.change({ remove: isLink((one) => one.key === encodedKey(publicKey)), add: line });
      const refused = await accepts(line);
      if (refused) return { state: "failed", ...refused };
      this.#checkTakes(hub, computer);
      this.#dropFrom((one) => one.computer === computer);
      const entry: From = { computer, name, key, line: id, lastAt: null };
      this.#store.change({ from: [...this.#store.kept.from, entry] });
      isIn = true;
    } catch (error) {
      if (error instanceof KeysFileError || error instanceof RangeError)
        return { state: "failed", message: error.message };
      throw error;
    } finally {
      if (!isIn) this.#removeLines((one) => one.id === id);
    }
    log(`The agents of the computer ${computer} may use this one`);
    this.#changed();
    return { state: "admitted", user, addresses };
  }

  #dropFrom(which: (from: From) => boolean): void {
    const gone = this.#store.kept.from.filter(which);
    if (!gone.length) return;
    this.#store.change({ from: this.#store.kept.from.filter((from) => !gone.includes(from)) });
    for (const { computer } of gone) {
      this.#taker.remove(computer);
      this.#options.log(`The agents of the computer ${computer} may not use this one any more`);
    }
    this.#removeLines((one) => gone.some(({ line }) => line === one.id));
    this.#changed();
  }

  /** The server refuses the computer of a line that stays, and the person hears of it. */
  #removeLines(which: (line: OwnLine) => boolean): void {
    try {
      this.#keys?.change({ remove: isLink(which) });
      this.#problem = undefined;
    } catch (error) {
      if (!(error instanceof KeysFileError)) throw error;
      this.#problem = `The key of a computer that may not use this one any more is still here. ${error.message}`;
      this.#options.log(`The key of a linked computer was not removed: ${error.message}`);
    }
  }

  #hasLine(id: string): boolean {
    try {
      return !!this.#keys?.read().own.some(isLink((one) => one.id === id));
    } catch (error) {
      if (error instanceof KeysFileError) return false;
      throw error;
    }
  }

  /** Whoever deleted a line by hand ended that link. A line that nothing here knows goes. */
  #matchLines(): void {
    const { account, log } = this.#options;
    if (!this.#keys || !account) return;
    try {
      const lines = this.#keys.read().own.filter(isLink(() => true));
      const known = this.#store.kept.from.filter(({ line, key }) =>
        lines.some((one) => one.id === line && one.key === encodedKey(Buffer.from(key, "base64"))),
      );
      if (known.length !== this.#store.kept.from.length) this.#store.change({ from: known });
      this.#removeLines((one) => !known.some(({ line }) => line === one.id));
      if (account.builtInSsh) return;
      for (const { line: id, key } of known) {
        const command = linkTakeCommand(account.program(), id);
        if (lines.some((one) => one.id === id && one.command === command)) continue;
        const publicKey = Buffer.from(key, "base64");
        this.#keys.change({
          remove: isLink((one) => one.id === id),
          add: computerLineText({ kind: "link", id, instance: this.#instance, publicKey, command }),
        });
      }
    } catch (error) {
      if (!(error instanceof KeysFileError || error instanceof RangeError)) throw error;
      log(`The keys of the linked computers were not checked: ${osReason(error)}`);
    }
  }

  readonly handlers: LinkHandlers = {
    "computerLinks.subscribe": (_params, call) => {
      const follower = (state: LinksState) => call.sendEvent("computerLinks.changed", state);
      call.subscribe("computer-links", () => this.#followers.delete(follower));
      this.#followers.add(follower);
      return this.#state();
    },
    "computerLinks.switch": (params) => {
      this.#switch(params);
      return {};
    },
    "computerLinks.key": async (params) => ({ key: await this.#key(params) }),
    "computerLinks.admit": (params) => this.#admit(params),
    "computerLinks.join": (params) => {
      this.#join(params);
      return {};
    },
    "computerLinks.end": ({ computer, out }) => {
      const kept = this.#store.kept.out.filter((other) => other !== computer);
      if (out) this.#store.change({ out: [computer, ...kept].slice(0, maxHubMembers) });
      this.computerRemoved(computer);
      this.#changed();
      return {};
    },
    "computerLinks.choose": (params) => this.#choose(params),
    "computerLinks.allow": ({ computer }) => {
      const { out } = this.#store.kept;
      if (out.includes(computer))
        this.#store.change({ out: out.filter((other) => other !== computer) });
      this.#changed();
      return {};
    },
  };
}

const isLink = (which: (line: OwnLine) => boolean) => (line: OwnLine) =>
  line.kind === "link" && which(line);

function hasFile(path: string): boolean {
  try {
    return readFileSync(path).length > 0;
  } catch {
    return false;
  }
}
