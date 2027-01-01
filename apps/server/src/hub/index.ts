import { hostname } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import {
  computerSettingName,
  errorCode,
  listedComputerSchema,
  savedSettings,
  serverIdSchema,
  type ForwardRequest,
  type HubState,
  type ListedComputer,
  type MachineIcon,
  type McpServer,
  type Notification,
  type Params,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { ComputerLinks, HubForLinks } from "../computer-links/index.ts";
import type { HubForGuests } from "../guests/index.ts";
import type { GuestNotice } from "../guests/own-copy.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers } from "../methods.ts";
import { hubChanged, mcpShared, type ChangeNotice } from "../notifications/changes.ts";
import { computerName } from "../phones/code.ts";
import type { Phones, PhonesOptions } from "../phones/phones.ts";
import type { SavedSettings } from "../saved-settings/index.ts";
import type { SessionClock } from "../timeline.ts";
import { runsInWsl } from "../wsl.ts";
import type { deliver } from "./courier.ts";
import { HubDevices } from "./devices.ts";
import { Keeper } from "./keeper.ts";
import { LeadDesk } from "./lead-desk.ts";
import { McpCounter, type CounterOptions } from "./mcp-counter.ts";
import { McpHere } from "./mcp-here.ts";
import type { HubLineOptions } from "./mcp-line.ts";
import { McpShares } from "./mcp-shares.ts";
import { Member, type MemberOptions } from "./member.ts";
import { inWindows, otherHome, staysOn } from "./problems.ts";
import { ReachDesk } from "./reach-desk.ts";
import { ReachHere, type ReachHereOptions } from "./reach-here.ts";
import { ReachSwitch } from "./reach-switch.ts";

type HubHandlers = Pick<
  Handlers,
  | "hub.subscribe"
  | "hub.key"
  | "hub.admit"
  | "hub.join"
  | "hub.remove"
  | "hub.reach"
  | "hub.take"
  | "hub.follow"
  | "hub.mcpAdd"
  | "hub.mcpShare"
  | "hub.mcpKeep"
  | "hub.mcpLeaveOut"
  | "hub.mcpMove"
>;

const setting = "hub.computer";
const reachSetting = "hub.reach";
const leftOutSetting = "hub.reachOut";

export interface HubOptions {
  hubChanged?: () => void;
  id: string;
  db: DatabaseSync;
  dataDir: string;
  uid: number | undefined;
  directory: Directory;
  saved: Pick<SavedSettings, "kept" | "value" | "onKept">;
  clock: SessionClock;
  log: (line: string) => void;
  shown: () => { icon: MachineIcon | undefined };
  displayName: () => string | undefined;
  automationName: (id: string) => string | undefined;
  account: Pick<PhonesOptions, "home" | "program" | "ssh" | "user" | "builtInSsh"> | undefined;
  notify: (notice: ChangeNotice) => void;
  inWsl?: boolean;
  deliver?: typeof deliver;
  network?: () => string;
  leadsElsewhere?: MemberOptions["leadsElsewhere"];
}

/** The part of the server that shares sessions with guests, as far as the hub has to ask it. */
export interface GuestSide {
  /** What to tell of the link of this hub that uses a loan of another computer, once. */
  noticeOf: (computer: string, loan: string) => GuestNotice | undefined;
  computerRemoved: (computer: string) => void;
  hubChanged: () => void;
  joined: () => void;
}

/** The part of the server that links this computer to others of the same hub. */
type LinkSide = Pick<ComputerLinks, "hubChanged" | "hubJoined" | "computerRemoved">;

/**
 * The hub collects the notices of a person's computers for their phones. This computer is the hub
 * or hands its notices to it, as its copy of the setting that names the hub says.
 */
export class Hub {
  readonly #options: HubOptions;
  readonly #inWsl: boolean;
  readonly #closed: string | undefined;
  readonly #member: Member;
  readonly #keeper: Keeper;
  readonly #followers = new Set<(state: HubState) => void>();
  #hub: string | null = null;
  #guests: GuestSide | undefined;
  #shares: McpShares | undefined;
  #counter: McpCounter | undefined;
  #here: McpHere | undefined;
  #addresses: (() => Promise<ListedComputer["addresses"]>) | undefined;
  readonly #reachSwitch: ReachSwitch;
  #reach: { desk: ReachDesk; here: ReachHere; leads: LeadDesk } | undefined;
  #links: LinkSide | undefined;
  #devices: HubDevices | undefined;

  useDevices(phones: Phones | undefined, current: () => ListedComputer | null) {
    const { db, clock, id } = this.#options;
    this.#devices = new HubDevices({ db, clock, id, phones, current, way: () => this.#member.way });
    this.#devices.use(this.#hub);
    return this.#devices.handlers;
  }

  constructor(options: HubOptions) {
    this.#options = options;
    const { id, db, dataDir, uid, directory, clock, log, displayName, account } = options;
    this.#inWsl = options.inWsl ?? runsInWsl();
    this.#closed = this.#inWsl ? inWindows : account ? undefined : otherHome;
    if (account?.builtInSsh) account.builtInSsh.take = (params) => this.#take(params);
    const changed = () => this.#changed();
    this.#reachSwitch = new ReachSwitch(db);
    this.#keeper = new Keeper({
      db,
      dataDir,
      uid,
      clock,
      log,
      displayName,
      account,
      changed,
      closed: this.#closed,
      removed: (computer) => {
        this.#devices?.forgetRemoved();
        this.#counter?.remove(computer);
        this.#shares?.forget(computer);
        this.#reach?.desk.remove(computer);
        this.#reach?.leads.remove(computer);
        this.#links?.computerRemoved(computer);
        this.#guests?.computerRemoved(computer);
      },
      guestNotice: (computer, loan) => this.#guests?.noticeOf(computer, loan),
    });
    this.#member = new Member({
      db,
      dataDir,
      directory,
      clock,
      log,
      changed,
      automationName: options.automationName,
      takeOwn: (notices) => this.#keeper.take(id, notices),
      deliver: options.deliver,
      network: options.network,
      leadsElsewhere: options.leadsElsewhere,
    });
    this.#use();
    options.saved.onKept(
      setting,
      () => {
        if (this.#chosen() === this.#hub) return;
        this.#use();
        this.#changed();
        options.hubChanged?.();
        this.#guests?.hubChanged();
        this.#links?.hubChanged();
        this.#tellOfHub();
      },
      (value, phone) => (value === this.#hub ? undefined : this.#devices?.warning(phone)),
    );
  }

  /**
   * Offers the MCP servers of `list` that a person put on the hub to the computers that joined. It
   * gives the ones of the hub for the agents of this computer.
   */
  serveMcp(
    options: Pick<CounterOptions, "list" | "environment" | "processes" | "listener" | "resolve"> & {
      startSsh?: HubLineOptions["start"];
    },
  ): McpHere {
    const { db, dataDir, clock, log } = this.#options;
    const { list } = options;
    const shares = new McpShares(db, list, clock);
    this.#shares = shares;
    this.#counter = new McpCounter({
      doors: this.#options.account?.builtInSsh?.doors,
      ...options,
      dataDir,
      clock,
      log,
      shares,
      computerOf: (line) => this.#keeper.computerOf(line),
      used: () => this.#changed(),
    });
    const here = new McpHere({
      db,
      clock,
      log,
      list,
      changed: () => this.#changed(),
      start: options.startSsh,
      way: () => this.#member.way,
    });
    this.#here = here;
    here.use(this.#hub, this.#keeper.isHub);
    list.follow(() => this.#changed());
    this.#offerMcp();
    return here;
  }

  /** Tells the computers that joined where this one can be reached, each time they bring notices. */
  tellAddresses(addresses: () => Promise<ListedComputer["addresses"]>): void {
    this.#addresses = addresses;
  }

  /**
   * Lets devices reach the computers that joined through the hub, where a person switched that on.
   * It gives what to call when this computer's SSH server may be another one.
   */
  serveReach(
    options: Pick<ReachHereOptions, "sshServer" | "network" | "start" | "socket" | "random">,
  ): () => void {
    const { id, dataDir, clock, log, saved } = this.#options;
    const changed = () => this.#changed();
    const leftOut = () => savedSettings[leftOutSetting].read(saved.value(leftOutSetting)) ?? [];
    const desk = new ReachDesk({
      doors: this.#options.account?.builtInSsh?.doors,
      dataDir,
      clock,
      log,
      changed,
      computerOf: (line) => this.#keeper.computerOf(line),
      isMember: (computer) => this.#keeper.isMember(computer),
      isLeftOut: (computer) => leftOut().includes(computer),
    });
    const here = new ReachHere({
      ...options,
      clock,
      log,
      changed,
      way: () => this.#member.way,
    });
    const leads = new LeadDesk({
      doors: this.#options.account?.builtInSsh?.doors,
      dataDir,
      clock,
      log,
      computerOf: (line) => this.#keeper.computerOf(line),
      connect: (computer, request) => this.connect(computer, request),
    });
    this.#reach = { desk, here, leads };
    saved.onKept(reachSetting, () => {
      if (saved.value(reachSetting) !== true) this.#setReach(false);
    });
    saved.onKept(leftOutSetting, () => {
      if (leftOut().includes(id) && !this.#keeper.isHub) this.#setReach(false);
      desk.leftOutChanged();
    });
    this.#useReach();
    return () => here.serverChanged();
  }

  /** Leads a stream that a device opened to the SSH server of a computer that joined. */
  connect(computer: string, request: ForwardRequest): void {
    if (this.#reach) this.#reach.desk.connect(computer, request);
    else request.refuse("forwarding_disabled");
  }

  #setReach(isOn: boolean): void {
    if (this.#reachSwitch.set(isOn) || isOn) this.#useReach();
  }

  #useReach(): void {
    const { isHub } = this.#keeper;
    const { isOn } = this.#reachSwitch;
    const isOpen = isHub && this.#closed === undefined;
    void this.#reach?.desk.open(isOpen, isOn);
    void this.#reach?.leads.open(isOpen && isOn);
    this.#reach?.here.use(!isHub && isOn);
    this.#changed();
  }

  /** Gives the hub a moment to say which MCP servers a new session of this computer may use. */
  async prepareMcp(): Promise<void> {
    await this.#here?.prepare();
  }

  /** Notes that a session of this computer itself called a tool of an MCP server. */
  mcpUsed(server: string): void {
    if (this.#shares?.used(server, this.#options.id)) this.#changed();
  }

  #offerMcp(): void {
    const { isHub } = this.#keeper;
    if (!isHub) this.#shares?.end();
    void this.#counter?.open(isHub && this.#closed === undefined);
  }

  #changeMcp<T>(change: (shares: McpShares) => T): T {
    this.#keeper.checkHub();
    const result = change(this.#sharesNow());
    this.#counter?.changed();
    this.#changed();
    return result;
  }

  #sharesNow(): McpShares {
    if (!this.#shares) throw new Error("The MCP servers are not ready");
    return this.#shares;
  }

  #hereNow(): McpHere {
    if (!this.#here) throw new Error("The MCP servers are not ready");
    return this.#here;
  }

  /** Call it once the directory holds every session and automation. */
  start(): void {
    this.#member.start();
  }

  async stop(): Promise<void> {
    this.#member.stop();
    this.#devices?.stop();
    this.#here?.stop();
    this.#reach?.here.stop();
    this.#keeper.stop();
    await this.#reach?.leads.open(false);
    await this.#reach?.desk.open(false, false);
    await this.#counter?.stop();
  }

  get isHub(): boolean {
    return this.#keeper.isHub;
  }

  /** What the guests need to know of the hub. */
  get forGuests(): HubForGuests {
    const keeper = this.#keeper;
    const chosen = () => this.#hub;
    return {
      get id() {
        return chosen();
      },
      get isHub() {
        return keeper.isHub;
      },
      canBeJoined: this.#closed === undefined,
      way: () => this.#member.way,
      computerOf: (line) => keeper.computerOf(line),
      isMember: (computer) => keeper.isMember(computer),
    };
  }

  /** What the links to other computers need to know of the hub. */
  get forLinks(): HubForLinks {
    const keeper = this.#keeper;
    const chosen = () => this.#hub;
    return {
      get id() {
        return chosen();
      },
      get isHub() {
        return keeper.isHub;
      },
      way: () => this.#member.way,
      connect: (computer, request) => this.connect(computer, request),
    };
  }

  useLinks(links: LinkSide): void {
    this.#links = links;
  }

  useGuests(guests: GuestSide): void {
    this.#guests = guests;
  }

  made(notice: Notification): void {
    this.#member.made(notice);
  }

  answered(session: string, request: string): void {
    this.#member.answered(session, request);
  }

  /** Ends the notices about the sessions of a mission. */
  quieted(mission: string): void {
    this.#member.quieted(mission);
  }

  #chosen(): string | null {
    return serverIdSchema.safeParse(this.#options.saved.value(setting)).data ?? null;
  }

  /** Tells of the hub that an app brought. The words fit on every device. */
  #tellOfHub(): void {
    const { saved, clock, notify } = this.#options;
    const stamp = saved.kept(setting)?.stamp;
    const name = this.#hub === null ? undefined : this.#nameOf(this.#hub);
    const notice = stamp && hubChanged(stamp, name, clock.now());
    if (notice) notify(notice);
  }

  #nameOf(computer: string): string | null {
    const { id, saved, displayName } = this.#options;
    if (computer === id) return computerName(hostname(), displayName());
    const listed = listedComputerSchema.safeParse(saved.value(computerSettingName(computer)));
    return listed.data?.name ?? null;
  }

  #tellOfMcp(
    server: McpServer,
    { computers, by }: Pick<Params<"hub.mcpShare">, "computers" | "by">,
  ) {
    if (computers?.length !== 0)
      this.#options.notify(mcpShared(server, computers && computers.length, by));
  }

  #use(): void {
    const { uid, account } = this.#options;
    if (uid === undefined && !account?.builtInSsh) return;
    this.#hub = this.#chosen();
    const isHub = this.#hub === this.#options.id;
    if (uid !== undefined || isHub || this.#keeper.isHub) this.#keeper.use(isHub);
    if (uid !== undefined) {
      if (this.#devices?.reporting) this.#member.withdrawDevices();
      this.#member.use(this.#hub, isHub);
    }
    this.#devices?.use(this.#hub);
    this.#here?.use(this.#hub, isHub);
    this.#offerMcp();
    this.#reachSwitch.use(this.#hub);
    this.#reach?.here.use(false);
    this.#useReach();
  }

  #state(): HubState {
    const stays = staysOn(this.#options.shown().icon, this.#inWsl);
    const { link } = this.#member;
    const shared = this.#shares?.state;
    const mcpHere = this.#here?.state;
    return {
      hub: this.#hub,
      ...(stays && { stays }),
      ...(this.#closed && { closed: this.#closed }),
      ...(link && { link }),
      ...(shared && this.#keeper.isHub && { mcp: shared.mcp }),
      ...(shared?.mcpBefore.length && { mcpBefore: shared.mcpBefore }),
      ...(mcpHere && { mcpHere }),
      ...(this.#reach && this.#keeper.isHub && { reach: this.#reach.desk.state }),
      ...(this.#reach && link && { reachHere: this.#reach.here.state }),
      ...this.#keeper.state,
    };
  }

  async #take(params: ParsedParams<"hub.take">): Promise<Result<"hub.take">> {
    const result = this.#keeper.takeFrom(params);
    if (result.state === "gone") return result;
    let computer;
    if (params.devices && this.#devices) {
      computer = this.#keeper.computerOf(params.member);
      if (!computer) return { state: "gone" };
      const devices = await this.#devices.report(params.member, computer, params.devices);
      if (!devices) return { state: "gone" };
      result.devices = devices;
    }
    const addresses = await this.#addresses?.();
    if (computer && this.#keeper.computerOf(params.member) !== computer) return { state: "gone" };
    if (addresses?.length) result.addresses = addresses;
    return result;
  }

  #changed(): void {
    this.#options.account?.builtInSsh?.recheck();
    if (!this.#followers.size) return;
    const state = this.#state();
    for (const follower of this.#followers) follower(state);
  }

  readonly handlers: HubHandlers = {
    "hub.subscribe": (_params, call) => {
      const follower = (state: HubState) => call.sendEvent("hub.changed", state);
      call.subscribe("hub", () => this.#followers.delete(follower));
      this.#followers.add(follower);
      return this.#state();
    },
    "hub.key": async ({ hub }) => ({ key: await this.#member.key(hub) }),
    "hub.admit": (params) => this.#keeper.admit(params),
    "hub.join": (params) => {
      this.#member.join(params);
      this.#devices?.joined();
      this.#here?.joined();
      this.#reach?.here.startOver();
      this.#guests?.joined();
      this.#links?.hubJoined();
      return {};
    },
    "hub.remove": (params) => {
      this.#keeper.remove(params);
      return {};
    },
    "hub.mcpAdd": (params) => {
      const server = this.#changeMcp((shares) => shares.add(params));
      this.#tellOfMcp(server, params);
      return { server };
    },
    "hub.mcpShare": (params) => {
      const shared = this.#changeMcp((shares) => shares.share(params));
      if (shared) this.#tellOfMcp(shared, params);
      return {};
    },
    "hub.mcpKeep": ({ server }) => {
      this.#sharesNow().keep(server);
      this.#counter?.changed();
      this.#changed();
      return {};
    },
    "hub.mcpLeaveOut": (params) => {
      this.#hereNow().leaveOut(params);
      this.#changed();
      return {};
    },
    "hub.mcpMove": (params) => {
      this.#hereNow().move(params);
      this.#changed();
      return {};
    },
    "hub.reach": ({ hub, on }) => {
      if (this.#hub !== hub)
        throw new MethodError(errorCode.notAllowed, "Another hub is chosen on this computer.");
      this.#setReach(on);
      return {};
    },
    "hub.take": (params) => this.#take(params),
    "hub.follow": ({ after }, call) => {
      const { epoch } = this.#keeper;
      const { result, unsubscribe } = this.#keeper.follow(after, {
        notices: (notices) => call.sendEvent("hub.notices", { epoch, notices }),
        gone: () => call.sendEvent("hub.gone", {}),
      });
      call.subscribe("hub-notices", unsubscribe);
      return result;
    },
  };
}
