import {
  losesWorkOnRestart,
  machineIconOf,
  sessionWorking,
  settingsEntityId,
} from "@whaleshark/protocol";
import type {
  DirectoryChanged,
  DirectorySubscribeResult,
  Entity,
  MachineIcon,
} from "@whaleshark/protocol";
import type { RequestOutcome } from "../server-connection";
import type { ToldServer } from "../ssh/server-ids";

export type Activity = "idle" | "busy" | "unknown";
interface View {
  epoch: string;
  seq: number;
  busy: Set<string>;
  working: Set<string>;
  sessions: Map<string, boolean>;
  modes: Map<string, string | undefined>;
  agents: Map<string, string>;
  allowed?: boolean;
  keepAwake?: boolean;
  updateByItself?: boolean;
}

/** What a server calls its machine when it cannot read a name. */
const unknownName = "unknown";

interface Interruptions {
  retired: Set<string>;
  disabled: boolean;
}

function interruptions(view: View, changes: DirectoryChanged[], after: number): Interruptions {
  const retired = new Set<string>();
  let disabled = view.allowed === false;
  for (const change of changes) {
    if (change.epoch !== view.epoch || change.seq <= after) continue;
    for (const entity of change.entities) {
      if (
        entity.kind === "session" &&
        (entity.data.archivedAt != null ||
          (change.seq > view.seq && view.sessions.get(entity.id) !== false))
      )
        retired.add(entity.id);
      if (
        entity.kind === "settings" &&
        entity.id === settingsEntityId &&
        entity.data.allowPortForwardStreams === false
      )
        disabled = true;
    }
  }
  return { retired, disabled };
}

function apply(view: View, entities: Entity[]) {
  const working = !!view.working.size;
  let changed = false;
  for (const entity of entities) {
    if (entity.kind === "settings" && entity.id === settingsEntityId) {
      changed ||= view.allowed !== entity.data.allowPortForwardStreams;
      view.allowed = entity.data.allowPortForwardStreams;
      changed ||= view.keepAwake !== entity.data.keepAwake;
      view.keepAwake = entity.data.keepAwake;
      changed ||= view.updateByItself !== entity.data.updateByItself;
      view.updateByItself = entity.data.updateByItself;
    }
    if (entity.kind !== "session") continue;
    const archived = entity.data.archivedAt != null;
    changed ||= view.sessions.get(entity.id) !== archived;
    view.sessions.set(entity.id, archived);
    changed ||= view.agents.get(entity.id) !== entity.data.agent;
    changed ||= view.modes.get(entity.id) !== entity.data.mode;
    view.modes.set(entity.id, entity.data.mode);
    view.agents.set(entity.id, entity.data.agent);
    if (sessionWorking(entity.data)) view.working.add(entity.id);
    else view.working.delete(entity.id);
    if (losesWorkOnRestart(entity.data)) view.busy.add(entity.id);
    else view.busy.delete(entity.id);
  }
  return changed || working !== !!view.working.size;
}

export class Directory {
  #view?: View;
  #replay?: Interruptions;
  #known?: { epoch: string; seq: number };
  #pending?: Promise<RequestOutcome>;
  #changes: DirectoryChanged[] = [];
  #bytes = 0;
  #overflow = false;
  #listeners = new Set<() => void>();
  #request: () => Promise<RequestOutcome>;
  #limits: { events: number; bytes: number };
  #connection?: number;
  #watch = false;
  #retry?: ReturnType<typeof setTimeout>;
  #tooOld = false;
  #activity: Activity = "unknown";
  #revision = 0;
  #machineName?: string;
  #renamable = false;
  #machineIcon?: MachineIcon;
  #hasIcon = false;
  #server?: ToldServer;
  /** The epoch told on the current connection. */
  #epoch?: string;

  constructor(request: () => Promise<RequestOutcome>, limits: { events: number; bytes: number }) {
    this.#request = request;
    this.#limits = limits;
  }
  session(id: string) {
    if (!this.#view || this.#activity === "unknown") return "unknown";
    const archived = this.#view.sessions.get(id);
    return archived === undefined ? "missing" : archived ? "archived" : "present";
  }
  mode(id: string) {
    return this.session(id) === "present" ? this.#view?.modes.get(id) : undefined;
  }
  agent(id: string) {
    return this.session(id) === "present" ? this.#view?.agents.get(id) : undefined;
  }
  interrupted(session: string) {
    if (this.#replay?.retired.has(session)) return "retired";
    if (this.#replay?.disabled) return "disabled";
  }
  get allowPortForwardStreams() {
    return this.#activity === "unknown" ? undefined : this.#view?.allowed;
  }
  /** False once the person lets the computer sleep while an agent works. */
  get keepAwake() {
    return this.#view?.keepAwake;
  }
  /** Whether the server may be updated without a press. Undefined for one that has no such setting. */
  get updateByItself() {
    return this.#view?.updateByItself;
  }
  /** The last name the server gave its machine, kept while it is not connected. */
  get machineName() {
    return this.#machineName;
  }
  /** Whether that name is one the person can set on the server, which older servers do not take. */
  get renamable() {
    return this.#renamable;
  }
  /** The last icon the server gave its machine, kept while it is not connected. */
  get machineIcon() {
    return this.#machineIcon;
  }
  /** Whether the server gives an icon at all, which older servers do not. */
  get hasIcon() {
    return this.#hasIcon;
  }
  /** What the connected server says it is. */
  get server(): ToldServer | undefined {
    return this.#server?.epoch === this.#epoch ? this.#server : undefined;
  }
  #readServer(entities: Entity[], epoch: string) {
    const before = this.server;
    this.#epoch = epoch;
    for (const entity of entities) {
      if (entity.kind !== "machine") continue;
      const id = entity.data.serverId;
      this.#server = id === undefined ? undefined : { id, epoch };
    }
    if (this.server?.id === before?.id && this.server?.epoch === before?.epoch) return;
    for (const listener of this.#listeners) listener();
  }
  /** Reads a reply to a subscription that did not go through `subscribe`. */
  heard(reply: RequestOutcome) {
    if (reply.outcome !== "result" || reply.connection !== this.#connection) return;
    const { epoch, entities } = reply.result as DirectorySubscribeResult;
    this.#readServer(entities, epoch);
  }
  #readMachine(entities: Entity[]) {
    for (const entity of entities) {
      if (entity.kind !== "machine") continue;
      this.#renamable = entity.data.hostName !== undefined;
      this.#hasIcon = entity.data.icon !== undefined;
      this.#machineIcon = machineIconOf(entity.data);
      const name = entity.data.name.replace(/\p{Cc}/gu, " ").trim();
      if (name && name !== unknownName) this.#machineName = name;
      for (const listener of this.#listeners) listener();
    }
  }
  get working() {
    return this.#activity !== "unknown" && !!this.#view?.working.size;
  }
  get activity() {
    return this.#activity;
  }
  get busySessions() {
    return [...(this.#view?.busy ?? [])];
  }
  get revision() {
    return this.#revision;
  }
  onChange(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #publish(activity: Activity, changed = false) {
    if (activity === this.#activity && !changed) return;
    this.#activity = activity;
    if (activity !== "idle") this.#revision++;
    for (const listener of this.#listeners) listener();
  }
  reset(connection?: number) {
    this.#connection = connection;
    this.#epoch = undefined;
    this.#known = undefined;
    this.#pending = undefined;
    this.#changes = [];
    this.#view = undefined;
    this.#tooOld = false;
    clearTimeout(this.#retry);
    this.#publish("unknown");
    if (this.#watch && connection !== undefined) void this.subscribe();
  }

  watch() {
    if (!this.#watch) {
      this.#watch = true;
      for (const listener of this.#listeners) listener();
    }
    if (!this.#view && this.#connection !== undefined && !this.#tooOld) void this.subscribe();
  }

  recheck() {
    this.#pending = undefined;
    this.#view = undefined;
    this.#publish("unknown");
    if (this.#connection !== undefined) void this.subscribe();
  }

  async fresh() {
    this.#watch = true;
    const connection = this.#connection;
    if (this.#pending) await this.#pending;
    if (connection === undefined || connection !== this.#connection || this.#tooOld) return false;
    const reply = await this.subscribe();
    return (
      reply.outcome === "result" &&
      reply.connection === this.#connection &&
      this.activity !== "unknown" &&
      !this.#pending
    );
  }

  get watching() {
    return this.#watch;
  }
  async page() {
    const connection = this.#connection;
    if (this.#pending && (this.#changes.length || this.#overflow)) {
      const previous = await this.#pending;
      if (connection !== this.#connection) return previous;
    }
    const reply = await this.subscribe();
    if (connection === this.#connection && reply.outcome === "result" && !this.#view)
      return this.subscribe();
    return reply;
  }

  subscribe() {
    if (this.#pending) return this.#pending;
    clearTimeout(this.#retry);
    this.#changes = [];
    this.#overflow = false;
    this.#bytes = 0;
    const startedAt = this.#view?.seq;
    const known = this.#known;
    const pending = this.#request().then((reply) => {
      if (this.#pending !== pending) return reply;
      this.#pending = undefined;
      if (reply.outcome === "result" && reply.connection === this.#connection && !this.#overflow) {
        const { epoch, seq, reset, entities } = reply.result as DirectorySubscribeResult;
        this.#readMachine(entities);
        this.#readServer(entities, epoch);
        if (reset) {
          const previous = this.#view;
          if (previous && previous.epoch === epoch) {
            let through = previous.seq;
            for (const change of this.#changes) {
              if (change.epoch !== epoch || change.seq <= through) continue;
              if (change.previous !== through) this.#publish("unknown");
              through = change.seq;
            }
            if (seq > through) this.#publish("unknown");
          } else if (previous) this.#publish("unknown");
          const stale = previous?.epoch === epoch && startedAt !== undefined && seq < startedAt;
          if (stale) this.#publish("unknown");
          else {
            this.#view = {
              epoch,
              seq,
              busy: new Set(),
              working: new Set(),
              sessions: new Map(),
              agents: new Map(),
              modes: new Map(),
            };
            apply(this.#view, entities);
          }
          const view = this.#view!;
          const replay = previous
            ? undefined
            : interruptions(view, this.#changes, known?.epoch === epoch ? known.seq : -1);
          const valid = this.#changes.every((change) => this.#apply(change));
          this.#changes = [];
          if (this.#known?.epoch === epoch && view.seq < this.#known.seq) {
            this.#lost();
            return {
              outcome: "failure" as const,
              machine: reply.machine,
              reason: "timeout" as const,
            };
          }
          if (valid) {
            this.#known = { epoch, seq: view.seq };
            this.#tooOld = false;
            this.#replay = replay;
            this.#publish(view.busy.size ? "busy" : "idle", true);
            this.#replay = undefined;
            if (stale)
              return {
                outcome: "failure" as const,
                machine: reply.machine,
                reason: "timeout" as const,
              };
            return reply;
          }
        }
      }
      this.#changes = [];
      this.#tooOld = reply.outcome === "error" && reply.code === "unknown_method";
      this.#lost();
      return reply;
    });
    this.#pending = pending;
    return pending;
  }

  #lost() {
    this.#view = undefined;
    this.#publish("unknown");
    if (this.#watch && this.#connection !== undefined && !this.#tooOld) {
      clearTimeout(this.#retry);
      this.#retry = setTimeout(() => void this.subscribe(), 5000);
    }
  }

  #apply(change: DirectoryChanged, publish = false) {
    const view = this.#view;
    if (!view || view.epoch !== change.epoch) return false;
    if (change.seq <= view.seq) return true;
    if (view.seq !== change.previous) return false;
    const changed = apply(view, change.entities);
    view.seq = change.seq;
    if (publish) this.#publish(view.busy.size ? "busy" : "idle", changed);
    return true;
  }
  change(change: DirectoryChanged) {
    this.#readMachine(change.entities);
    this.#readServer(change.entities, change.epoch);
    if (!this.#known || (this.#known.epoch === change.epoch && this.#known.seq < change.seq))
      this.#known = { epoch: change.epoch, seq: change.seq };
    if (this.#pending) {
      if (this.#overflow) return;
      this.#bytes += Buffer.byteLength(JSON.stringify(change));
      if (this.#changes.length >= this.#limits.events || this.#bytes > this.#limits.bytes) {
        this.#overflow = true;
        this.#changes = [];
        this.#publish("unknown");
      } else {
        this.#changes.push(change);
        if (this.#view) {
          if (!this.#apply(change, true)) {
            this.#view = undefined;
            this.#publish("unknown");
          }
        } else if (change.entities.some((e) => e.kind === "session" && losesWorkOnRestart(e.data)))
          this.#publish("busy");
      }
    } else if (this.#view) {
      if (!this.#apply(change, true)) {
        this.#lost();
        return;
      }
    }
  }
}
