import type { DirectoryChanged, DirectorySubscribeResult, Entity } from "@whaleshark/protocol";
import type { RequestOutcome } from "../server-connection";

export type Activity = "idle" | "busy" | "unknown";
interface View {
  epoch: string;
  seq: number;
  busy: Set<string>;
}

function apply(view: View, entities: Entity[]) {
  for (const entity of entities) {
    if (entity.kind !== "session") continue;
    if (entity.data.state === "working" || entity.data.state === "needs-you")
      view.busy.add(entity.id);
    else view.busy.delete(entity.id);
  }
}

export class Directory {
  #view?: View;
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

  constructor(request: () => Promise<RequestOutcome>, limits: { events: number; bytes: number }) {
    this.#request = request;
    this.#limits = limits;
  }
  get activity() {
    return this.#activity;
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
  #publish(activity: Activity) {
    if (activity === this.#activity) return;
    this.#activity = activity;
    if (activity !== "idle") this.#revision++;
    for (const listener of this.#listeners) listener();
  }
  reset(connection?: number) {
    this.#connection = connection;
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

  async fresh() {
    this.#watch = true;
    const connection = this.#connection;
    if (this.#pending) await this.#pending;
    if (connection === undefined || connection !== this.#connection || this.#tooOld) return false;
    const reply = await this.subscribe();
    return (
      reply.outcome === "result" &&
      reply.connection === this.#connection &&
      this.activity === "idle" &&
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
    const pending = this.#request().then((reply) => {
      if (this.#pending !== pending) return reply;
      this.#pending = undefined;
      if (reply.outcome === "result" && reply.connection === this.#connection && !this.#overflow) {
        const { epoch, seq, reset, entities } = reply.result as DirectorySubscribeResult;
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
          const stale = previous?.epoch === epoch && seq < previous.seq;
          if (stale) this.#publish("unknown");
          else {
            this.#view = { epoch, seq, busy: new Set() };
            apply(this.#view, entities);
          }
          const view = this.#view!;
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
            this.#publish(view.busy.size ? "busy" : "idle");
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

  #apply(change: DirectoryChanged) {
    const view = this.#view;
    if (!view || view.epoch !== change.epoch) return false;
    if (change.seq <= view.seq) return true;
    if (view.seq !== change.previous) return false;
    apply(view, change.entities);
    view.seq = change.seq;
    return true;
  }
  change(change: DirectoryChanged) {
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
        if (
          change.entities.some(
            (e) =>
              e.kind === "session" && (e.data.state === "working" || e.data.state === "needs-you"),
          )
        )
          this.#publish("busy");
      }
    } else if (this.#view) {
      if (!this.#apply(change)) {
        this.#lost();
        return;
      }
      this.#publish(this.#view.busy.size ? "busy" : "idle");
    }
  }
}
