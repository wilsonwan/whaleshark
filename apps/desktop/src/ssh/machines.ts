import type { AttemptKind, PageSink, RequestOutcome, ServerConnection } from "../server-connection";
import type { ConnectionState } from "../server-state";
import { localMachine } from "../server-state";
import type { MachineView } from "./describe";
import { checkEntry, endpointOf, sameRoute, type EntryField, type MachineEntry } from "./entry";
import type { OpenSshGate } from "./openssh";
import { storeProblemMessage, type MachineStore } from "./store";

export interface MachineSummary {
  id: string;
  name: string;
  kind: "local" | "ssh";
  /** False after Disconnect, when the app keeps no link. */
  active: boolean;
  state: ConnectionState;
  activity?: "idle" | "busy" | "unknown";
  host?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  connectAtStart?: boolean;
}

export type MachineResult =
  | { ok: true; id: string }
  | { ok: false; field?: EntryField; message: string };

export const localName = "This computer";
export const saveFailedMessage = "The connection could not be saved.";
export const gone = "This connection no longer exists.";
export const onlinePollMs = 2_000;

export interface Machines {
  list(): MachineSummary[];
  onChange(listener: (machines: MachineSummary[]) => void): () => void;
  save(input: unknown): MachineResult;
  remove(id: unknown): MachineResult;
  connect(id: unknown): void;
  disconnect(id: unknown): void;
  retry(id: unknown): Promise<void>;
  choose(id: unknown): void;
  chosen(): string;
  describe(id: unknown): Promise<MachineView>;
  storeProblem(): string | null;
}

export type ChosenServer = Pick<
  ServerConnection,
  "state" | "retry" | "acknowledge" | "attachPage" | "pageReset" | "upload" | "dropUpload"
> & {
  /** Refused unless `machine` is the chosen one: the page may not know yet that it changed. */
  request(
    method: unknown,
    params: unknown,
    options: unknown,
    machine: unknown,
  ): Promise<RequestOutcome>;
};

export interface RegistryOptions {
  local: ServerConnection;
  store: MachineStore;
  gate: Pick<OpenSshGate, "refresh">;
  /** Returns a connection that is not started. */
  connect(machine: { id: string; socket: string; entry: () => MachineEntry }): ServerConnection;
  describe(entry: MachineEntry): Promise<MachineView>;
  online?: () => boolean;
  pollMs?: number;
  log?: (line: string) => void;
}

interface Link {
  route: AbortController;
  signIn: AbortController;
  id: string;
  entry?: MachineEntry;
  connection: ServerConnection;
  active: boolean;
  off: () => void;
}

export class MachineRegistry {
  #options: RegistryOptions;
  #links = new Map<string, Link>();
  #current: Link;
  #page: PageSink | undefined;
  #listeners = new Set<(machines: MachineSummary[]) => void>();
  #problem: boolean;
  #poll: ReturnType<typeof setInterval> | undefined;
  #wasOnline = true;
  #closed = false;
  #pageNumber = 0;

  constructor(options: RegistryOptions) {
    this.#options = options;
    const read = options.store.read();
    this.#problem = read.problem;
    this.#current = this.#addLink({ id: localMachine, connection: options.local, active: true });
    for (const entry of read.data.machines) this.#addEntry(entry, entry.connectAtStart);
    this.#current = this.#links.get(read.data.chosen ?? "") ?? this.#current;
  }

  #addLink(link: Omit<Link, "off" | "route" | "signIn">): Link {
    const offState = link.connection.onStateChange(() => this.#changed());
    const offActivity = link.connection.directory.onChange(() => this.#changed());
    const full: Link = {
      ...link,
      route: new AbortController(),
      signIn: new AbortController(),
      off: () => {
        offState();
        offActivity();
      },
    };
    this.#links.set(link.id, full);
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
    const online = this.#options.online;
    if (online) {
      this.#wasOnline = online();
      this.#poll = setInterval(() => {
        const now = online();
        if (now && !this.#wasOnline) this.networkBack();
        this.#wasOnline = now;
      }, this.#options.pollMs ?? onlinePollMs);
      this.#poll.unref?.();
    }
  }

  networkBack(): void {
    for (const link of this.#links.values()) {
      if (link.entry && link.connection.waiting) link.connection.retry();
    }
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

  #link(id: unknown): Link | undefined {
    return typeof id === "string" ? this.#links.get(id) : undefined;
  }

  #changed(): void {
    if (this.#closed || this.#listeners.size === 0) return;
    const list = this.list();
    for (const listener of this.#listeners) listener(list);
  }

  #persist(machines: MachineEntry[], chosen: string): boolean {
    try {
      this.#options.store.write({ machines, chosen });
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

  #select(next: Link): void {
    if (next === this.#current) return;
    this.#current.connection.attachPage(undefined);
    this.#current = next;
    next.connection.attachPage(this.#page);
    this.#page?.state(next.connection.state);
    this.#changed();
  }

  list(): MachineSummary[] {
    return [...this.#links.values()].map((link) => {
      const { entry } = link;
      const summary: MachineSummary = {
        id: link.id,
        name: entry?.name ?? localName,
        kind: entry ? "ssh" : "local",
        active: link.active,
        state: link.connection.state,
      };
      if (link.connection.directory.watching) summary.activity = link.connection.directory.activity;
      if (entry) {
        summary.host = entry.host;
        if (entry.user !== undefined) summary.user = entry.user;
        if (entry.port !== undefined) summary.port = entry.port;
        if (entry.identityFile !== undefined) summary.identityFile = entry.identityFile;
        summary.connectAtStart = entry.connectAtStart;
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
    const checked = checkEntry(input, others, undefined, this.#options.store.platform);
    if (!checked.ok) return checked;
    const { entry } = checked;
    const entries = editing
      ? this.#entries().map((saved) => (saved.id === entry.id ? entry : saved))
      : [...this.#entries(), entry];
    if (!this.#persist(entries, editing ? this.#current.id : entry.id)) {
      return { ok: false, message: saveFailedMessage };
    }
    if (editing?.entry) {
      const before = editing.entry;
      editing.entry = entry;
      if (!sameRoute(before, entry)) {
        editing.route.abort();
        editing.route = new AbortController();
        editing.connection.restart(endpointOf(entry), "person");
      }
      this.#changed();
    } else {
      const link = this.#addEntry(entry, true);
      link.connection.start("person");
      this.#select(link);
      this.#changed();
    }
    return { ok: true, id: entry.id };
  }

  remove(id: unknown): MachineResult {
    const link = this.#link(id);
    if (!link?.entry) return { ok: false, message: gone };
    const entries = this.#entries().filter((entry) => entry.id !== link.id);
    const chosen = this.#current === link ? localMachine : this.#current.id;
    if (!this.#persist(entries, chosen)) return { ok: false, message: saveFailedMessage };
    if (this.#current === link) this.#select(this.#links.get(localMachine)!);
    link.route.abort();
    this.#links.delete(link.id);
    link.off();
    link.connection.close();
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
    link.signIn.abort();
    link.signIn = new AbortController();
    link.connection.stop();
    this.#changed();
  }

  async retry(id: unknown, kind: AttemptKind = "person"): Promise<void> {
    const link = this.#link(id);
    if (!link) return;
    if (!link.active) return this.#activate(link, kind);
    if (link.connection.attempting) return;
    const page = this.#pageNumber;
    const state = link.connection.state;
    if (link.entry) await this.#options.gate.refresh();
    if (page === this.#pageNumber && state === link.connection.state) link.connection.retry(kind);
  }

  choose(id: unknown): void {
    const link = this.#link(id);
    if (!link) return;
    if (link.active && link.connection.state.state === "needs-person") void this.retry(id);
    else this.#activate(link);
    if (link === this.#current) return;
    this.#select(link);
    const chosen = link.id;
    this.#persist(this.#entries(), chosen);
  }

  async describe(id: unknown): Promise<MachineView> {
    const entry = this.#link(id)?.entry;
    if (!entry) return { error: gone };
    return this.#options.describe(entry);
  }

  target(id: string) {
    const link = this.#links.get(id);
    if (!link || this.#closed) return;
    return {
      id,
      name: link.entry?.name ?? localName,
      connection: link.connection,
      signal: link.route.signal,
      signInSignal: link.signIn.signal,
    };
  }

  get server(): ChosenServer {
    const current = () => this.#current;
    return {
      get state() {
        return current().connection.state;
      },
      request: async (method, params, options, machine) =>
        machine === current().id
          ? current().connection.request(method, params, options)
          : { outcome: "failure", machine: current().id, reason: "not_connected" },
      upload: (params, bytes, id, machine) =>
        current().connection.upload(params, bytes, id, machine),
      dropUpload: (id, machine) => current().connection.dropUpload(id, machine),
      retry: () => void this.retry(current().id, "background"),
      acknowledge: (count) => current().connection.acknowledge(count),
      attachPage: (page) => {
        this.#page = page;
        current().connection.attachPage(page);
      },
      pageReset: () => {
        this.#pageNumber++;
        current().connection.pageReset();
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
      chosen: () => this.#current.id,
      describe: (id) => this.describe(id),
      storeProblem: () => (this.#problem ? storeProblemMessage : null),
    };
  }
}
