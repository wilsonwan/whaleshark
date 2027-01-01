import { isDeepStrictEqual } from "node:util";
import {
  listedComputerSchema,
  maxComputerAddresses,
  otherComputersFeature,
  phoneSignOutFeature,
  type HostKey,
  type ListedComputer,
  type MachineIcon,
} from "@whaleshark/protocol";
import type {
  AttemptKind,
  PageSink,
  RequestOutcome,
  ServerConnection,
  SeveralWays,
} from "../server-connection";
import type { ConnectionState } from "../server-state";
import { localMachine, localName } from "../server-state";
import { checkSteps, type CheckStep, type StepResult, type Target } from "./check";
import type { MachineView } from "./describe";
import {
  checkEntry,
  endpointOf,
  entryHost,
  connectionName,
  newMachineId,
  sameRoute,
  type EntryField,
  type MachineEntry,
} from "./entry";
import { joinedEntry, type FindWay, type Way } from "./join";
import type { HubWays } from "./hub-ways";
import { letInCommand, type KeyCommand, type KeyLine } from "./key-line";
import { sameHostKey, type KnownKeys } from "./known-keys";
import type { OpenSshGate } from "./openssh";
import type { OwnSshFiles } from "./own-files";
import type { Reached } from "./reached";
import type { UpdateStage } from "../setup/updates";
import { settleServers } from "./server-ids";
import type { HostTarget } from "./tailnet";
import {
  keptWays,
  sameWay,
  wayKind,
  type AcceptsWay,
  type LearnedWay,
  type WayKind,
} from "../../../../packages/ways/src/ways";
import { storeProblemMessage, type KnownComputer, type MachineStore } from "./store";

export interface MachineSummary {
  id: string;
  name: string;
  /** The last icon the server gave. */
  icon?: MachineIcon;
  /** The id of the server there, which saved choices name the computer by. */
  serverId?: string;
  kind: "local" | "ssh";
  /** False after Disconnect, when the app keeps no link. */
  active: boolean;
  route: number;
  /** Changes with the destination and stays the same across Disconnect and Connect. */
  destinationVersion: number;
  selection?: number;
  state: ConnectionState;
  activity?: "idle" | "busy" | "unknown";
  host?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  connectAtStart?: boolean;
  /** It came from the list of the person's computers, and accepts only the host keys it is pinned to. */
  listed?: true;
  /** The person is still adding it, so the server is to be installed there once. */
  adding?: true;
  /** How many attempts to connect ended without a connection, also when the state stayed the same. */
  failedAttempts?: number;
  update?: UpdateStage;
  /** Each way to it, the one of the connection itself first. Absent until more than one is known. */
  ways?: MachineWay[];
}

export interface MachineWay {
  /** `named` for a host that is no address on a local network or in Tailscale. */
  kind: WayKind | "named" | "hub";
  /** The host of a `named` way, as the person typed it. */
  name?: string;
  /** Absent for the hub, and while it is not known where the host leads. */
  address?: string;
  port?: number;
  inUse?: true;
}

export type JoinResult =
  | { state: "joined"; id: string }
  | Exclude<Way, { state: "access" | "no-access" }>
  | { state: "removed" }
  | { state: "no-access" }
  | { state: "failed"; message: string };

/**
 * `try`: only where this app knows a host key of the computer. `let-in`: the person compared the
 * number of a request, and the device that let the app's own key in confirmed the host keys.
 * `hub`: only the app’s own key, and the hub supplies host keys only on first contact.
 */
const joinWays = ["try", "let-in", "hub"] as const;
type JoinWay = (typeof joinWays)[number];

export type MachineResult =
  | { ok: true; id: string }
  | { ok: false; field?: EntryField; message: string };

const saveFailedMessage = "The connection could not be saved.";
export const gone = "This connection no longer exists.";
const onlinePollMs = 1_000;

export interface Machines {
  list(): MachineSummary[];
  onChange(listener: (machines: MachineSummary[]) => void): () => void;
  save(input: unknown): MachineResult;
  remove(id: unknown): MachineResult;
  connect(id: unknown): void;
  disconnect(id: unknown): void;
  retry(id: unknown): Promise<void>;
  choose(id: unknown): void;
  chosen(): string | null;
  describe(id: unknown): Promise<MachineView>;
  /** Where this computer reaches an SSH connection. Undefined for the local server. */
  reached(id: unknown): Promise<Reached | undefined>;
  /** Undefined for the local server. */
  trustedWay(id: unknown): Promise<TrustedWay | undefined>;
  /** One step of the check of an SSH connection. The local server has none to check. */
  check(id: unknown, step: unknown): Promise<StepResult>;
  /** What lets this computer in when it is run on a computer that takes keys only. */
  keyCommand(id: unknown): Promise<KeyCommand | undefined>;
  storeProblem(): string | null;
  /** What this app calls itself and the public key it asks for access with. */
  device(): { name: string; key: string } | undefined;
  /** Connects to a computer of the list, when this app gets in there. */
  join(
    listed: unknown,
    way: unknown,
    attempt?: unknown,
    savedMachine?: unknown,
  ): Promise<JoinResult>;
  cancelJoin(id: unknown, attempt: unknown): void;
  /** The connection to the hub and the servers it leads to now, or null for no way through it. */
  setHubWay(way: unknown): void;
}

/** How this computer gets to another one, with the host keys that it accepts there already. */
export interface TrustedWay {
  /** Empty when another computer is in between. */
  addresses: ListedComputer["addresses"];
  hostKeys: HostKey[];
}

export type MachineServers = MachineRegistry["server"];

export interface RegistryOptions {
  local?: ServerConnection;
  nativeWindows?: boolean;
  store: MachineStore;
  gate: Pick<OpenSshGate, "refresh">;
  /** Returns a connection that is not started. */
  connect(machine: { id: string; socket: string; entry: () => MachineEntry }): ServerConnection;
  describe(entry: MachineEntry): Promise<MachineView>;
  reached?(entry: MachineEntry): Promise<Reached | undefined>;
  check?(entry: MachineEntry, step: CheckStep): Promise<StepResult>;
  online?: () => boolean;
  /** Another text whenever the computer joined another network. */
  network?: () => string;
  pollMs?: number;
  findWay?: FindWay;
  knownKeys?: KnownKeys;
  keyLine?: KeyLine;
  /** Where `ssh` goes for the entry, or why that cannot be read. */
  target?: (entry: MachineEntry) => Promise<Target | string>;
  files?: OwnSshFiles;
  /** Whether an address that a server told may be used. Without it, none is kept. */
  acceptsWay?: AcceptsWay;
  /** Where the host of the connection leads now. */
  typedWay?: (entry: MachineEntry) => Promise<TypedWay | undefined>;
  /** This computer's own name, for when no server here has one. */
  deviceName?: () => string;
  hubWays?: Pick<HubWays, "use" | "ledTo">;
  log?: (line: string) => void;
}

export interface TypedWay extends LearnedWay {
  /** False when another computer is in between. */
  isDirect: boolean;
}

interface Link {
  routeNumber: number;
  destinationVersion: number;
  route: AbortController;
  signIn: AbortController;
  id: string;
  entry?: MachineEntry;
  connection: ServerConnection;
  active: boolean;
  update?: UpdateStage;
  /** What its server said of its computer on this connection. */
  told?: ListedComputer;
  asked?: number;
  typed?: TypedWay;
  off: () => void;
}

/** What the server gave stays through an edit. A name taken from the host follows the host. */
function identified(input: unknown, saved: MachineEntry | undefined): unknown {
  if (typeof input !== "object" || input === null) return input;
  const { host, identityFile, expected } = input as Record<string, unknown>;
  const fromHost = typeof host === "string" ? connectionName(host) : "";
  const keeps = saved && saved.name !== connectionName(saved.host);
  return {
    ...input,
    name: keeps ? saved.name : fromHost,
    icon: saved?.icon,
    serverId: saved?.serverId,
    hostKeys: saved?.hostKeys,
    ownKey: identityFile ? undefined : saved?.ownKey,
    expected: saved ? saved.expected : expected,
    adding: saved ? saved.adding : true,
    ways: saved?.ways,
    lastWay: saved?.lastWay,
  };
}

/** Whether an attempt found a server there, also one that does not run or is another version. */
function hasServer(state: ConnectionState): boolean {
  return state.state === "not-installed"
    ? state.reason === "old"
    : ["connected", "not-running", "incompatible"].includes(state.state);
}

export class MachineRegistry {
  #options: RegistryOptions;
  #links = new Map<string, Link>();
  #current: Link | undefined;
  #page: PageSink | undefined;
  #listeners = new Set<(machines: MachineSummary[]) => void>();
  #problem: boolean;
  #poll: ReturnType<typeof setInterval> | undefined;
  #wasOnline = true;
  #changes = 0;
  #closed = false;
  #pageNumber = 0;
  #selection = 1;
  #nextRoute = 1;
  #localServerId: string | undefined;
  #copies = new Set<string>();
  #removed: Set<string>;
  #known: Map<string, KnownComputer>;
  #joining = new Map<string, { attempts: Set<string | undefined>; result: Promise<JoinResult> }>();

  constructor(options: RegistryOptions) {
    this.#options = options;
    const read = options.store.read();
    this.#problem = read.problem;
    this.#localServerId = read.data.localServerId;
    this.#removed = new Set(read.data.removed);
    this.#known = new Map(read.data.known?.map((one) => [one.id, one]));
    if (options.hubWays) options.hubWays.ledTo = read.data.ledTo ?? [];
    if (options.local) this.#addLink({ id: localMachine, connection: options.local, active: true });
    for (const entry of read.data.machines) this.#addEntry(entry, entry.connectAtStart);
    this.#current = this.#links.get(read.data.chosen ?? "");
    if (this.#localServerId && !!read.data.nativeWindows !== !!options.nativeWindows)
      this.changeLocal();
    else if (!this.#current && read.data.chosen !== undefined)
      this.#persist(this.#entries(), undefined);
  }

  #addLink(
    link: Omit<Link, "off" | "route" | "routeNumber" | "destinationVersion" | "signIn">,
  ): Link {
    const offState = link.connection.onStateChange((state) => {
      if (hasServer(state)) this.added(link.id);
      if (full.entry) this.#followWays(full, state);
      this.#changed();
    });
    const offComputer = link.connection.onComputer((computer) => {
      if (computer) full.told = computer;
      this.#keepWays(full);
    });
    const offActivity = link.connection.directory.onChange(() => {
      this.#keepIdentity(full);
      this.#keepServers();
      this.#keepWays(full);
      this.#changed();
    });
    const routeNumber = this.#nextRoute++;
    const full: Link = {
      ...link,
      routeNumber,
      destinationVersion: routeNumber,
      route: new AbortController(),
      signIn: new AbortController(),
      off: () => {
        offState();
        offComputer();
        offActivity();
      },
    };
    this.#links.set(link.id, full);
    if (this.#page) link.connection.attachPage(this.#page);
    return full;
  }

  #addEntry(entry: MachineEntry, active: boolean): Link {
    const holder: { link?: Link } = {};
    const connection = this.#options.connect({
      id: entry.id,
      socket: endpointOf(entry),
      entry: () => holder.link?.entry ?? entry,
    });
    const link = this.#addLink({ id: entry.id, entry, connection, active });
    holder.link = link;
    if (!active) connection.stop();
    return link;
  }

  start(): void {
    for (const link of this.#links.values()) if (link.active) link.connection.start();
    const { online, network = () => "" } = this.#options;
    if (online) {
      this.#wasOnline = online();
      let joined = network();
      this.#poll = setInterval(() => {
        const now = online();
        const joins = network();
        if (now && !this.#wasOnline) this.networkBack();
        else if (now && joins !== joined)
          for (const link of this.#links.values()) link.connection.check(true, this.#several(link));
        this.#wasOnline = now;
        joined = joins;
      }, this.#options.pollMs ?? onlinePollMs);
      this.#poll.unref?.();
    }
  }

  networkBack(): void {
    for (const link of this.#links.values()) {
      if (link.entry && link.connection.waiting) link.connection.retry();
      else link.connection.check(true, this.#several(link));
    }
  }

  #several({ entry, connection, typed }: Link): SeveralWays | undefined {
    if (!entry?.ways?.length) return undefined;
    const { address } = connection.way ?? typed ?? { address: entry.host };
    return { isLeft: wayKind(address) === "local" };
  }

  /** Checks every connection, as `ServerConnection.check` does. */
  checkConnections(fresh: boolean): void {
    for (const link of this.#links.values()) link.connection.check(fresh);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#poll);
    for (const link of this.#links.values()) {
      link.route.abort();
      link.off();
      link.connection.close();
    }
    this.#listeners.clear();
  }

  /** A computer that waits for its next attempt, and that the hub leads to now, makes it at once. */
  setHubWay(way: unknown): void {
    const { hubWays } = this.#options;
    if (!hubWays) return;
    const before = hubWays.ledTo;
    const found = hubWays.use(way);
    if (hubWays.ledTo.join() !== before.join()) this.#persist(this.#entries(), this.#current?.id);
    for (const { entry, connection } of this.#links.values())
      if (entry?.serverId && found.includes(entry.serverId)) connection.check(false);
  }

  #link(id: unknown): Link | undefined {
    return typeof id === "string" ? this.#links.get(id) : undefined;
  }

  #changed(): void {
    if (this.#closed || this.#listeners.size === 0) return;
    const change = ++this.#changes;
    const list = this.list();
    for (const listener of this.#listeners) {
      listener(list);
      if (change !== this.#changes) return;
    }
  }

  #persist(machines: MachineEntry[], chosen: string | undefined, removedId?: string): boolean {
    const removed = new Set(this.#removed);
    if (removedId) removed.add(removedId);
    for (const entry of machines) if (entry.serverId) removed.delete(entry.serverId);
    try {
      this.#options.store.write({
        machines,
        chosen,
        localServerId: this.#localServerId,
        ...(this.#options.nativeWindows && { nativeWindows: true }),
        known: [...this.#known.values()],
        removed: [...removed],
        ledTo: this.#options.hubWays?.ledTo,
      });
      this.#removed = removed;
      return true;
    } catch {
      this.#options.log?.("The saved connections could not be written");
      return false;
    }
  }

  #entries(): MachineEntry[] {
    return [...this.#links.values()].flatMap((link) => (link.entry ? [link.entry] : []));
  }

  #activate(link: Link, kind: AttemptKind = "person"): void {
    if (link.active) return;
    link.active = true;
    link.connection.start(kind);
    this.#changed();
  }

  #select(next: Link | undefined): void {
    if (next === this.#current) return;
    this.#selection++;
    this.#current = next;
    this.#changed();
  }

  #name({ entry, connection }: Link): string {
    if (entry) return entry.name;
    const reported = connection.directory.machineName;
    if (!reported) return localName;
    return connectionName(reported);
  }

  #keepIdentity(link: Link): void {
    const { machineName, renamable, machineIcon, hasIcon } = link.connection.directory;
    if (!link.entry) return;
    const name = renamable && machineName ? connectionName(machineName) : link.entry.name;
    const icon = hasIcon ? machineIcon : link.entry.icon;
    const isMet = !!link.entry.expected && !!link.connection.directory.server;
    if (name === link.entry.name && icon === link.entry.icon && !isMet) return;
    const { icon: _before, expected, ...rest } = link.entry;
    const entry = { ...rest, ...(expected && !isMet && { expected }) };
    link.entry = { ...entry, name, ...(icon && { icon }) };
    this.#persist(this.#entries(), this.#current?.id);
  }

  /** Asks a server that connected for its addresses, and remembers the way that led there. */
  #followWays(link: Link, state: ConnectionState): void {
    if (state.state !== "connected" || state.connection === link.asked) return;
    link.asked = state.connection;
    link.told = undefined;
    const { entry, connection } = link;
    const { way } = connection;
    if (entry && !state.throughHub && !sameWay(entry.lastWay, way)) {
      const { lastWay: _before, ...rest } = entry;
      link.entry = { ...rest, ...(way && { lastWay: way }) };
      this.#persist(this.#entries(), this.#current?.id);
    }
    const isCurrent = () => link.asked === state.connection && !this.#closed;
    if (state.features.includes(phoneSignOutFeature)) {
      const name =
        this.#links.get(localMachine)?.connection.directory.machineName ??
        this.#options.deviceName?.() ??
        "Computer";
      void connection.request(
        "phones.introduce",
        {
          name: name.slice(0, 1024),
          device: "computer",
          ...(entry?.ownKey && { key: this.device()?.key }),
        },
        { connection: state.connection },
      );
    }
    if (state.features.includes(otherComputersFeature))
      void connection.request("computers.subscribe", {}).then((reply) => {
        const { data } = listedComputerSchema.safeParse(
          reply.outcome === "result" ? reply.result.computer : undefined,
        );
        if (!isCurrent() || !data || link.told) return;
        link.told = data;
        this.#keepWays(link);
      });
    if (!state.throughHub && !way && entry)
      void this.#options.typedWay?.(entry).then((typed) => {
        if (!isCurrent()) return;
        link.typed = typed;
        this.#changed();
      });
  }

  /** Keeps the addresses that the server of a connection tells, once it is known to be that server. */
  #keepWays(link: Link): void {
    const { entry, told, connection } = link;
    const { acceptsWay } = this.#options;
    if (!entry || !told || !acceptsWay || this.#links.get(link.id) !== link) return;
    if (told.id !== entry.serverId || told.id !== connection.directory.server?.id) return;
    const { ways: before = [], lastWay, ...rest } = entry;
    const typed = { address: entry.host.replace(/^\[|\]$/g, ""), port: entry.port ?? 22 };
    const accepts: AcceptsWay = (way) => acceptsWay(way) && !sameWay(way, typed);
    const ways = keptWays(told.addresses, before, accepts, maxComputerAddresses);
    if (isDeepStrictEqual(ways, before)) return;
    const last = ways.find((way) => sameWay(way, lastWay));
    link.entry = { ...rest, ...(ways.length && { ways }), ...(last && { lastWay: last }) };
    this.#persist(this.#entries(), this.#current?.id);
    this.#changed();
  }

  #ways({ entry, connection, typed }: Link): MachineWay[] | undefined {
    if (!entry?.ways?.length) return undefined;
    const { pageState, way: used } = connection;
    const isConnected = pageState.state === "connected";
    const isThroughHub = isConnected && !!pageState.throughHub;
    const isTyped = (way: LearnedWay | undefined) =>
      !way || (!!typed?.isDirect && sameWay(way, typed));
    const inUse = (isUsed: boolean) =>
      isConnected && !isThroughHub && isUsed && { inUse: true as const };
    const host = entry.host.replace(/^\[|\]$/g, "");
    const kind = wayKind(host);
    return [
      {
        kind: kind ?? "named",
        ...(!kind && { name: entry.host }),
        ...(typed
          ? { address: typed.address, port: typed.port }
          : kind && { address: host, port: entry.port ?? 22 }),
        ...inUse(isTyped(used)),
      },
      ...entry.ways
        .filter((way) => !isTyped(way))
        .map((way) => ({
          kind: wayKind(way.address) ?? ("local" as const),
          ...way,
          ...inUse(sameWay(way, used)),
        })),
      ...(isThroughHub ? [{ kind: "hub" as const, inUse: true as const }] : []),
    ];
  }

  /** Where the update of the server there stands, for the page. */
  setUpdate(id: string, update: UpdateStage | undefined): void {
    const link = this.#links.get(id);
    if (!link || isDeepStrictEqual(link.update, update)) return;
    link.update = update;
    this.#changed();
  }

  /** Nothing is installed there by itself from now on. */
  added(id: string): void {
    const link = this.#links.get(id);
    if (!link?.entry?.adding) return;
    const { adding: _until, ...entry } = link.entry;
    link.entry = entry;
    this.#persist(this.#entries(), this.#current?.id);
    this.#changed();
  }

  #serverId(link: Link): string | undefined {
    return link.entry ? link.entry.serverId : this.#localServerId;
  }

  #keepServers(): void {
    const links = [...this.#links.values()];
    const { held, copies } = settleServers(
      links.map((link) => ({
        connection: link.id,
        kept: this.#serverId(link),
        told: link.connection.directory.server,
      })),
    );
    if ([...copies].some((id) => !this.#copies.has(id)))
      this.#options.log?.("Two connected servers have the same id, so they are kept apart");
    this.#copies = copies;
    const changed = links.filter((link) => held.get(link.id) !== this.#serverId(link));
    if (!changed.length) return;
    for (const link of changed) {
      const serverId = held.get(link.id);
      if (!link.entry) {
        this.#localServerId = serverId;
        continue;
      }
      const { serverId: _before, ways: _ways, lastWay: _last, ...entry } = link.entry;
      link.entry = { ...entry, ...(serverId && { serverId }) };
    }
    this.#persist(this.#entries(), this.#current?.id);
  }

  list(): MachineSummary[] {
    return [...this.#links.values()].map((link) => {
      const { entry } = link;
      const icon = entry ? entry.icon : link.connection.directory.machineIcon;
      const summary: MachineSummary = {
        id: link.id,
        name: this.#name(link),
        ...(icon && { icon }),
        ...(this.#serverId(link) && { serverId: this.#serverId(link) }),
        kind: entry ? "ssh" : "local",
        active: link.active,
        route: link.routeNumber,
        destinationVersion: link.destinationVersion,
        state: link.connection.pageState,
      };
      if (link.connection.failedAttempts) summary.failedAttempts = link.connection.failedAttempts;
      if (link.update) summary.update = link.update;
      if (link === this.#current) summary.selection = this.#selection;
      if (link.connection.directory.watching) summary.activity = link.connection.directory.activity;
      if (entry) {
        summary.host = entry.host;
        if (entry.user !== undefined) summary.user = entry.user;
        if (entry.port !== undefined) summary.port = entry.port;
        if (entry.identityFile !== undefined) summary.identityFile = entry.identityFile;
        summary.connectAtStart = entry.connectAtStart;
        if (entry.hostKeys) summary.listed = true;
        if (entry.adding) summary.adding = true;
        const ways = this.#ways(link);
        if (ways) summary.ways = ways;
      }
      return summary;
    });
  }

  save(input: unknown): MachineResult {
    const given =
      typeof input === "object" && input !== null ? (input as { id?: unknown }).id : undefined;
    const editing = given === undefined ? undefined : this.#link(given);
    if (given !== undefined && !editing?.entry) return { ok: false, message: gone };
    const others = this.#entries().filter((entry) => entry.id !== editing?.id);
    const checked = checkEntry(
      identified(input, editing?.entry),
      others,
      undefined,
      this.#options.store.platform,
    );
    if (!checked.ok) return checked;
    const { entry } = checked;
    if (editing?.entry && !sameRoute(editing.entry, entry)) {
      delete entry.serverId;
      delete entry.ways;
      delete entry.lastWay;
      delete editing.typed;
    }
    const entries = editing
      ? this.#entries().map((saved) => (saved.id === entry.id ? entry : saved))
      : [...this.#entries(), entry];
    if (!this.#persist(entries, this.#current?.id)) {
      return { ok: false, message: saveFailedMessage };
    }
    if (editing?.entry) {
      const before = editing.entry;
      editing.entry = entry;
      if (!sameRoute(before, entry)) this.#reroute(editing, endpointOf(entry));
      this.#changed();
    } else {
      const link = this.#addEntry(entry, true);
      link.connection.start("person");
      this.#changed();
    }
    return { ok: true, id: entry.id };
  }

  device(): { name: string; key: string } | undefined {
    const { files, deviceName } = this.#options;
    if (!files) return undefined;
    const here = this.#links.get(localMachine)?.connection.directory.machineName;
    try {
      return { name: here ?? deviceName?.() ?? localName, key: files.publicKey() };
    } catch {
      this.#options.log?.("The app's own key could not be read or made");
      return undefined;
    }
  }

  async join(
    input: unknown,
    how: unknown,
    attempt?: unknown,
    savedMachine?: unknown,
  ): Promise<JoinResult> {
    const listed = listedComputerSchema.safeParse(input);
    const way = joinWays.find((one) => one === how);
    if (!listed.success || !way) return { state: "failed", message: saveFailedMessage };
    const selected = this.#link(savedMachine);
    if (
      savedMachine !== undefined &&
      (way !== "let-in" || selected?.entry?.serverId !== listed.data.id)
    )
      return { state: "failed", message: gone };
    const id = selected?.id ?? listed.data.id;
    if (way === "hub" && this.#removed.has(id)) return { state: "removed" };
    const running = this.#joining.get(id);
    const token = typeof attempt === "string" ? attempt : undefined;
    if (running) {
      running.attempts.add(token);
      return running.result;
    }
    const attempts = new Set([token]);
    const result = this.#join(listed.data, way, () => attempts.size === 0, selected).finally(() => {
      if (this.#joining.get(id)?.attempts === attempts) this.#joining.delete(id);
    });
    this.#joining.set(id, { attempts, result });
    return result;
  }

  cancelJoin(id: unknown, attempt: unknown): void {
    if (typeof id !== "string" || typeof attempt !== "string") return;
    const running = this.#joining.get(id);
    if (running?.attempts.delete(attempt) && !running.attempts.size) this.#joining.delete(id);
  }

  async #join(
    listed: ListedComputer,
    how: JoinWay,
    cancelled: () => boolean,
    selected?: Link,
  ): Promise<JoinResult> {
    const there = () =>
      selected
        ? this.#links.get(selected.id)
        : [...this.#links.values()].find((link) => this.#serverId(link) === listed.id);
    const before = there();
    const fromHub = how === "hub";
    if (fromHub && !listed.hostKeys.length) return { state: "no-access" };
    if (before && fromHub) {
      const entry = before.entry;
      const pins = entry?.hostKeys ?? (entry && (await this.#options.knownKeys?.(entry)));
      if (pins?.length && !pins.some((key) => listed.hostKeys.some((one) => sameHostKey(one, key))))
        return { state: "other-key" };
      return { state: "joined", id: before.id };
    }
    const saved = before?.entry && !hasServer(before.connection.state) ? before.entry : undefined;
    if (before && (!saved || how !== "let-in")) {
      if (saved) {
        before.entry = { ...saved, adding: true };
        this.#persist(this.#entries(), this.#current?.id);
      }
      this.#activate(before);
      return { state: "joined", id: before.id };
    }
    await this.#options.gate.refresh();
    if (this.#closed || cancelled()) return { state: "unreachable" };
    const hostKeys = how === "let-in" ? listed.hostKeys : await this.#pins(listed, fromHub);
    if (this.#closed || cancelled()) return { state: "unreachable" };
    if (!hostKeys.length) return { state: fromHub ? "other-key" : "no-access" };
    const pinned = { ...listed, hostKeys };
    const own = this.#known.get(listed.id)?.letIn;
    const found = (await this.#options.findWay?.(
      pinned,
      how !== "try" ? ["own"] : own ? ["person", "own"] : ["person"],
    )) ?? { state: "unreachable" as const };
    if (this.#closed || cancelled()) return { state: "unreachable" };
    if (fromHub && there()) return { state: "unreachable" };
    if (
      before &&
      (before.entry !== saved || there() !== before || hasServer(before.connection.state))
    )
      return { state: "unreachable" };
    if ((!saved && how === "let-in") || ((saved || fromHub) && found.state === "access")) {
      this.#remember(listed.id, { letIn: true, hostKeys });
      if (!saved) this.#persist(this.#entries(), this.#current?.id);
    }
    if (found.state === "no-access") return { state: "no-access" };
    if (found.state !== "access") return found;
    const { host, port, own: withOwnKey } = found;
    const entries = this.#entries();
    const checked = checkEntry(
      {
        ...joinedEntry(saved?.id ?? newMachineId(), pinned, { host, port, own: withOwnKey }),
        ...(saved && {
          name: saved.name,
          icon: saved.icon,
          connectAtStart: saved.connectAtStart,
          ways: saved.ways,
        }),
        adding: true,
      },
      entries.filter((entry) => entry !== saved),
      undefined,
      this.#options.store.platform,
    );
    if (!checked.ok) return { state: "failed", message: checked.message };
    const { entry } = checked;
    const next = saved ? entries.map((one) => (one === saved ? entry : one)) : [...entries, entry];
    if (!this.#persist(next, this.#current?.id))
      return { state: "failed", message: saveFailedMessage };
    if (before) {
      before.entry = entry;
      delete before.typed;
      this.#reroute(before, endpointOf(entry));
      this.#activate(before);
    } else {
      const link = this.#addEntry(entry, true);
      link.connection.start("background");
      this.#changed();
    }
    return { state: "joined", id: entry.id };
  }

  #remember(id: string, what: Omit<KnownComputer, "id">): void {
    const letIn = what.letIn ?? this.#known.get(id)?.letIn;
    this.#known.delete(id);
    this.#known.set(id, { ...what, id, ...(letIn && { letIn }) });
  }

  /**
   * Only keys known for this computer or its addresses, excluding those of other computers.
   * An approved device can take its first keys from the hub.
   */
  async #pins(listed: ListedComputer, fromHub: boolean): Promise<HostKey[]> {
    const { knownKeys = async () => [] } = this.#options;
    const known = this.#known.get(listed.id);
    const among = (keys: readonly HostKey[]) => (key: HostKey) =>
      keys.some((one) => sameHostKey(one, key));
    if (known?.hostKeys) return known.hostKeys.some(among(listed.hostKeys)) ? known.hostKeys : [];
    const keysAt = async (places: readonly HostTarget[]) =>
      (await Promise.all(places.map((place) => knownKeys(place)))).flat();
    const previous = known?.at ? await knownKeys(known.at) : [];
    const mine =
      fromHub && previous.length
        ? previous
        : [
            ...previous,
            ...(await keysAt(
              listed.addresses.map(({ address, port }) => ({ host: entryHost(address), port })),
            )),
          ];
    const claimed = fromHub && !mine.length ? listed.hostKeys : listed.hostKeys.filter(among(mine));
    if (!claimed.length) return [];
    const others = [
      ...this.#entries().filter(({ serverId }) => serverId !== listed.id),
      ...[...this.#known.values()].flatMap(({ id, hostKeys, at }) =>
        id === listed.id || !(hostKeys || at) ? [] : [{ hostKeys, ...(at ?? { host: "" }) }],
      ),
    ];
    const theirs = [
      ...others.flatMap(({ hostKeys }) => hostKeys ?? []),
      ...(await keysAt(others.filter(({ hostKeys }) => !hostKeys))),
    ];
    const isTheirs = among(theirs);
    return claimed.filter((key) => !isTheirs(key));
  }

  #reroute(link: Link, socket: string): void {
    link.routeNumber = this.#nextRoute++;
    link.destinationVersion = link.routeNumber;
    link.route.abort();
    link.route = new AbortController();
    link.connection.restart(socket, "person");
  }

  /** The server of this computer is another one from now on. */
  changeLocal(): void {
    const link = this.#links.get(localMachine);
    if (!link) return;
    this.#localServerId = undefined;
    this.#persist(this.#entries(), this.#current?.id);
    this.#reroute(link, link.connection.state.socket);
    this.#changed();
  }

  remove(id: unknown): MachineResult {
    const link = this.#link(id);
    if (!link?.entry) return { ok: false, message: gone };
    const entries = this.#entries().filter((entry) => entry.id !== link.id);
    const next = this.#current === link ? undefined : this.#current;
    const { serverId, hostKeys, host, port } = link.entry;
    if (serverId)
      this.#remember(
        serverId,
        hostKeys ? { hostKeys } : { at: { host, ...(port !== undefined && { port }) } },
      );
    if (!this.#persist(entries, next?.id, serverId))
      return { ok: false, message: saveFailedMessage };
    this.#links.delete(link.id);
    this.#options.files?.forget(link.id);
    link.off();
    this.#select(next);
    link.route.abort();
    link.connection.close();
    this.#keepServers();
    this.#changed();
    return { ok: true, id: link.id };
  }

  connect(id: unknown): void {
    const link = this.#link(id);
    if (link) this.#activate(link);
  }

  disconnect(id: unknown): void {
    const link = this.#link(id);
    if (!link?.entry || !link.active) return;
    link.active = false;
    link.routeNumber = this.#nextRoute++;
    link.signIn.abort();
    link.signIn = new AbortController();
    link.connection.stop();
    this.#changed();
  }

  #matchesChoice(link: Link, selection: unknown) {
    return selection === undefined || (link === this.#current && selection === this.#selection);
  }

  async retry(
    id: unknown,
    kind: AttemptKind = "person",
    origin?: { route: unknown; selection: unknown },
  ): Promise<void> {
    const link = this.#link(id);
    if (!link) return;
    const current = () =>
      !origin ||
      (link.active &&
        link.routeNumber === origin.route &&
        this.#matchesChoice(link, origin.selection));
    if (!current()) return;
    if (!link.active) return this.#activate(link, kind);
    if (!link.connection.canRetry(kind)) return;
    const page = this.#pageNumber;
    const generation = link.connection.retryGeneration;
    if (link.entry) await this.#options.gate.refresh();
    if (
      !this.#closed &&
      this.#link(id) === link &&
      page === this.#pageNumber &&
      generation === link.connection.retryGeneration &&
      current()
    )
      link.connection.retry(kind);
  }

  choose(id: unknown): void {
    const link = this.#link(id);
    if ((!link && id !== null) || link === this.#current) return;
    this.#select(link);
    this.#persist(this.#entries(), link?.id);
  }

  async describe(id: unknown): Promise<MachineView> {
    const entry = this.#link(id)?.entry;
    if (!entry) return { error: gone };
    return this.#options.describe(entry);
  }

  async reached(id: unknown): Promise<Reached | undefined> {
    const entry = this.#link(id)?.entry;
    return entry && this.#options.reached?.(entry);
  }

  async trustedWay(id: unknown): Promise<TrustedWay | undefined> {
    const entry = this.#link(id)?.entry;
    if (!entry) return undefined;
    const { target, knownKeys = async () => [] } = this.#options;
    const [where, hostKeys] = await Promise.all([
      target?.(entry),
      entry.hostKeys ?? knownKeys(entry),
    ]);
    const direct = typeof where === "object" && !where.proxy;
    return {
      addresses: direct ? [{ address: where.hostname, port: where.port }] : [],
      hostKeys,
    };
  }

  async check(id: unknown, step: unknown): Promise<StepResult> {
    const entry = this.#link(id)?.entry;
    if (!entry || !checkSteps.includes(step as CheckStep) || !this.#options.check)
      return { outcome: "skipped", detail: gone };
    return this.#options.check(entry, step as CheckStep);
  }

  async keyCommand(id: unknown): Promise<KeyCommand | undefined> {
    const entry = this.#link(id)?.entry;
    if (!entry) return undefined;
    const { files, keyLine } = this.#options;
    const line = entry.ownKey ? files?.publicLine() : await keyLine?.(entry);
    return { command: line === undefined ? null : letInCommand(line) };
  }

  target(id: string) {
    const link = this.#links.get(id);
    if (!link || this.#closed) return;
    return {
      id,
      name: this.#name(link),
      connection: link.connection,
      signal: link.route.signal,
      route: link.routeNumber,
      active: link.active,
      signInSignal: link.signIn.signal,
    };
  }

  #connected(machine: unknown, number: unknown, selection?: unknown) {
    const link = this.#link(machine);
    if (!link?.active || this.#closed || typeof number !== "number") return;
    if (!this.#matchesChoice(link, selection)) return;
    const state = link.connection.pageState;
    if (state.state === "connected" && state.connection === number) return link.connection;
  }

  async #dispatch(
    machine: unknown,
    number: unknown,
    selection: unknown,
    run: (connection: ServerConnection) => Promise<RequestOutcome>,
  ): Promise<RequestOutcome & { connection?: number }> {
    if (
      !this.#links.size ||
      typeof number !== "number" ||
      !Number.isSafeInteger(number) ||
      number < 1
    )
      return {
        outcome: "failure",
        machine: this.#link(machine)?.id ?? "",
        reason: "not_connected",
      };
    const connection = this.#connected(machine, number, selection);
    if (!connection)
      return {
        outcome: "failure",
        machine: this.#link(machine)?.id ?? "",
        connection: number,
        reason: "connection_lost",
      };
    const page = this.#pageNumber;
    const reply = await run(connection);
    if (page !== this.#pageNumber || connection !== this.#connected(machine, number, selection))
      return {
        outcome: "failure",
        machine: connection.machine,
        connection: number,
        reason: "connection_lost",
      };
    return reply.outcome === "result" ? reply : { ...reply, connection: number };
  }

  get server() {
    return {
      getState: (machine: unknown) => this.#link(machine)?.connection.pageState,
      request: (
        method: unknown,
        params: unknown,
        options: unknown,
        machine: unknown,
        number: unknown,
        selection?: unknown,
      ) =>
        this.#dispatch(machine, number, selection, (connection) =>
          connection.request(method, params, options),
        ),
      upload: (
        params: unknown,
        bytes: unknown,
        id: unknown,
        machine: unknown,
        number: unknown,
        selection?: unknown,
      ) =>
        this.#dispatch(machine, number, selection, (connection) =>
          connection.upload(params, bytes, id, machine),
        ),
      dropUpload: (id: unknown, machine: unknown, number: unknown) =>
        this.#connected(machine, number)?.dropUpload(id, machine),
      sendData: (transfer: unknown, bytes: unknown, machine: unknown, number: unknown) =>
        this.#connected(machine, number)?.sendData(transfer, bytes, machine),
      retry: (machine: unknown, route: unknown, selection?: unknown) => {
        void this.retry(machine, "background", { route, selection });
      },
      acknowledge: (count: unknown, machine: unknown, number: unknown) =>
        this.#connected(machine, number)?.acknowledge(count),
      attachPage: (page: PageSink | undefined) => {
        this.#page = page;
        for (const link of this.#links.values()) link.connection.attachPage(page);
      },
      pageReset: () => {
        this.#pageNumber++;
        for (const link of this.#links.values()) link.connection.pageReset();
      },
    };
  }

  get machines(): Machines {
    return {
      list: () => this.list(),
      onChange: (listener) => {
        this.#listeners.add(listener);
        return () => void this.#listeners.delete(listener);
      },
      save: (input) => this.save(input),
      remove: (id) => this.remove(id),
      connect: (id) => this.connect(id),
      disconnect: (id) => this.disconnect(id),
      retry: (id) => this.retry(id),
      choose: (id) => this.choose(id),
      chosen: () => this.#current?.id ?? null,
      describe: (id) => this.describe(id),
      reached: (id) => this.reached(id),
      trustedWay: (id) => this.trustedWay(id),
      check: (id, step) => this.check(id, step),
      keyCommand: (id) => this.keyCommand(id),
      storeProblem: () => (this.#problem ? storeProblemMessage : null),
      device: () => this.device(),
      join: (...args) => this.join(...args),
      cancelJoin: (id, attempt) => this.cancelJoin(id, attempt),
      setHubWay: (way) => this.setHubWay(way),
    };
  }
}
