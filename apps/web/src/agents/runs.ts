import {
  errorCode,
  setupEvents,
  type Params,
  type SetupRun,
  type SetupStep,
} from "@whaleshark/protocol";
import { listAgents, refreshAgents } from "../new-session/agents";
import {
  type Agent,
  type SessionSource,
  type SetupEvent,
  type SetupSnapshot,
  failed,
  ok,
  type Failure,
  type Outcome,
} from "../sessions";
import { append, blocked, type Action, type Output } from "./setup";

export interface Run {
  summary: SetupRun;
  text: string;
  link?: string;
  /** Where a sign-in is. Absent when the server does not say it. */
  step?: SetupStep;
  apiKey?: boolean;
  owned: boolean;
  interrupted?: boolean;
  missing?: boolean;
  sending?: boolean;
  stopping?: boolean;
  error?: string;
}

/** Why the last install of an agent did not work. An older server gives no reason. */
export interface InstallFailure {
  reason?: string;
  log: string;
  /** Whether it did not even start. */
  refused?: boolean;
}

type RunEvent = Exclude<SetupEvent, { name: "agents.modelsChanged" }>;
type WithoutRun<T> = T extends unknown ? Omit<T, "run"> : never;
export type SetupAnswer = WithoutRun<Params<"agents.setupInput">>;

interface Read {
  active: Run[];
  ended: Set<string>;
}

interface PendingStart {
  agent: string;
  action: Action;
  login?: Run;
  lost: () => void;
}

function forgetOwner(run: Run) {
  run.owned = false;
  if (run.summary.action === "signIn") {
    run.text = "";
    run.link = run.step = undefined;
  }
}

export class Setups {
  readonly source: SessionSource;
  readonly machine: string;
  #connection?: number;
  #read?: Read;
  #unsubscribe?: () => void;
  #listeners = new Set<() => void>();
  #version = 0;
  #runs = new Map<string, Run>();
  #starting?: PendingStart;
  #batch?: { refresh: boolean };
  #failures = new Map<string, InstallFailure>();
  /** Installs that ended, by agent, until the list of agents shows what they did. */
  #settling = new Map<string, Run>();
  #early = new Map<string, { output?: Output; step?: SetupStep }>();
  status: "loading" | "ready" | "offline" | "unsupported" | "failed" = "offline";
  error?: string;

  constructor(source: SessionSource, machine: string) {
    this.source = source;
    this.machine = machine;
  }

  snapshot = () => this.#version;
  #notify() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  #current() {
    const status = this.source.getConnection();
    if (status.source === "sample") return 0;
    if (
      status.state.machine === this.machine &&
      (!this.source.forMachine || status.live) &&
      status.state.state === "connected"
    )
      return status.state.connection;
    return undefined;
  }

  #connect = () => {
    const next = this.#current();
    if (next === this.#connection) return;
    this.#connection = next;
    this.#read = undefined;
    const pending = this.#starting;
    this.#starting = undefined;
    pending?.lost();
    this.#early.clear();
    for (const run of this.#runs.values()) {
      if (
        (run.owned || run === pending?.login) &&
        run.summary.action === "signIn" &&
        run.summary.state === "running"
      )
        run.interrupted = true;
      forgetOwner(run);
      run.sending = run.stopping = false;
    }
    this.status = "offline";
    this.error = undefined;
    if (next !== undefined) this.refresh();
    else this.#notify();
  };

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    if (!this.#unsubscribe) {
      const stopEvents = this.source.subscribeSetup(this.#event);
      const stopConnection = this.source.subscribeConnection(this.#connect);
      this.#unsubscribe = () => {
        stopEvents();
        stopConnection();
      };
    }
    if (this.#current() !== this.#connection) this.#connect();
    else if (this.#connection !== undefined) this.refresh();
    return () => {
      this.#listeners.delete(listener);
      this.#release();
    };
  };

  #release() {
    if (this.#listeners.size || this.#batch) return;
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#read = undefined;
    this.#early.clear();
    this.#starting?.lost();
    this.#starting = undefined;
    for (const run of this.#runs.values()) if (run.summary.action === "signIn") forgetOwner(run);
  }

  async updateAll(agents: readonly Agent[]) {
    if (this.#batch) return;
    const batch = { refresh: false };
    this.#batch = batch;
    try {
      for (const agent of agents) {
        if (!(await this.start({ agent: agent.id, action: "install" }, true))) break;
      }
    } finally {
      this.#batch = undefined;
      this.#release();
      if (batch.refresh && this.#listeners.size) this.refresh();
    }
  }

  active() {
    return [...this.#runs.values()].filter(
      (run) => run.summary.state === "running" && !run.missing,
    );
  }

  reason(agent: string, action: Action, queues = false) {
    if (this.#connection === undefined || this.#connection !== this.#current())
      return "Connect first.";
    if (this.status !== "ready") return "Waiting for the list of setups.";
    if (this.#starting) return "Waiting for setup to start.";
    return blocked(
      this.active().map((run) => run.summary),
      agent,
      action,
      queues,
    );
  }

  /** The agent's install that runs, waits or has just ended. "starting" before the server knows it. */
  installing(agent: string): Run | "starting" | undefined {
    const run = this.active().find(
      ({ summary }) => summary.agent === agent && summary.action === "install",
    );
    if (run) return run;
    const starting = this.#starting?.agent === agent && this.#starting.action === "install";
    return starting ? "starting" : this.#settling.get(agent);
  }

  /** The agent whose install the waiting ones wait for. */
  first() {
    return this.active().find(({ summary }) => summary.action === "install" && !summary.waiting)
      ?.summary.agent;
  }

  installFailure(agent: string) {
    return this.#failures.get(agent);
  }

  #installEnded(run: Run) {
    const { agent, state, reason } = run.summary;
    if (state === "failed" || state === "timed-out")
      this.#failures.set(agent, { reason, log: run.text });
    else this.#failures.delete(agent);
    this.#settling.set(agent, run);
    void refreshAgents(this.source).then(() => {
      if (this.#settling.get(agent) !== run) return;
      this.#settling.delete(agent);
      this.#notify();
    });
  }

  #track(summary: SetupRun) {
    let run = this.#runs.get(summary.id);
    if (!run) {
      run = { summary, text: "", owned: false };
      this.#runs.set(summary.id, run);
    }
    if (run.summary.state === "running") run.summary = summary;
    const early = this.#early.get(summary.id);
    if (early) {
      this.#early.delete(summary.id);
      if (early.output) this.#write(run, early.output);
      if (early.step) this.#move(run, early.step);
    }
    return run;
  }

  /** Whether what the server says of the run is for this app. */
  #mine(run: Run) {
    if (run.owned || run.summary.action !== "signIn") return true;
    if (this.#starting?.action !== "signIn" || this.#starting.agent !== run.summary.agent)
      return false;
    this.#starting.login = run;
    return true;
  }

  #move(run: Run, step: SetupStep) {
    if (this.#mine(run)) run.step = step;
  }

  #write(run: Run, output: Output) {
    if (!this.#mine(run)) return;
    run.text = append(run.text, output);
    if (run.summary.action === "signIn" && output.link) run.link = output.link;
  }

  #event = (event: SetupEvent) => {
    if (event.name === "agents.modelsChanged") return;
    if (this.#connection === undefined || this.#current() !== this.#connection) return;
    const action =
      event.name === "agents.setupChanged"
        ? event.data.run.action
        : this.#runs.get(event.data.run)?.summary.action;
    if (this.#read && action !== "signIn") {
      const on = this.#connection;
      queueMicrotask(() => {
        if (on === this.#connection && this.#listeners.size) this.#apply(event);
      });
    } else this.#apply(event);
  };

  #apply(event: RunEvent) {
    if (event.name === "agents.setupChanged") {
      const { run } = event.data;
      const tracked = this.#track(run);
      if (run.state !== "running") {
        this.#read?.ended.add(run.id);
        if (this.#starting?.agent !== run.agent && (run.action === "install" || !tracked.owned))
          this.#runs.delete(run.id);
        if (run.action === "install") this.#installEnded(tracked);
        else void refreshAgents(this.source);
      } else if (run.action === "install") this.#failures.delete(run.agent);
    } else if (event.name === "agents.setupStep") {
      const parsed = setupEvents["agents.setupStep"].data.safeParse(event.data);
      if (!parsed.success) return;
      const { run: id, ...step } = parsed.data;
      const run = this.#runs.get(id);
      if (run?.summary.state === "running") this.#move(run, step);
      if (!run && this.#starting) this.#early.set(id, { ...this.#early.get(id), step });
    } else {
      const parsed = setupEvents["agents.setupOutput"].data.safeParse(event.data);
      if (!parsed.success) return;
      const output = parsed.data;
      const run = this.#runs.get(output.run);
      if (run?.summary.state === "running") this.#write(run, output);
      if (!run && this.#starting) {
        const held = this.#early;
        const early = held.get(output.run);
        const previous = early?.output;
        held.set(output.run, {
          ...early,
          output: {
            run: output.run,
            text: append(previous?.text ?? "", output),
            link: output.link ?? previous?.link,
            replace:
              previous?.replace ||
              (output.replace && !previous?.text.includes("\n") ? true : undefined),
          },
        });
      }
    }
    this.#notify();
  }

  refresh = () => {
    if (this.#batch) {
      this.#batch.refresh = true;
      return;
    }
    if (this.#read || this.#connection === undefined || this.#current() !== this.#connection)
      return;
    const read: Read = { active: this.active(), ended: new Set() };
    this.#read = read;
    this.error = undefined;
    this.status = "loading";
    this.#notify();
    void this.source
      .setupRuns((snapshot) => {
        if (this.#read === read) this.#reconcile(read, snapshot);
      })
      .then((result) => {
        if (read !== this.#read) return;
        this.#read = undefined;
        if (result.ok) this.status = "ready";
        else if (result.failure.code === errorCode.unknownMethod) {
          this.status = "unsupported";
          this.#reconcile(read, []);
        } else {
          this.status = "failed";
          this.error = result.failure.message;
        }
        this.#notify();
      });
  };

  #reconcile(read: Read, snapshot: SetupSnapshot) {
    let reload = false;
    for (const run of read.active) {
      if (run.summary.state !== "running" || snapshot.some((item) => item.id === run.summary.id))
        continue;
      run.missing = true;
      forgetOwner(run);
      this.#runs.delete(run.summary.id);
      reload = true;
    }
    for (const { text, log, ...entry } of snapshot) {
      if (read.ended.has(entry.id)) continue;
      if (entry.action === "install" && !this.#failures.get(entry.agent)?.refused) {
        this.#failures.delete(entry.agent);
        if (entry.state === "failed" || entry.state === "timed-out")
          this.#failures.set(entry.agent, { reason: entry.reason, log: log ?? "" });
      }
      if (entry.state === "running") {
        const run = this.#track(entry);
        if (entry.action === "install") run.text = text ?? "";
      } else {
        const known = this.#runs.get(entry.id);
        if (known?.summary.state === "running") reload = true;
        if (this.#starting?.agent === entry.agent && this.#starting.action === entry.action) {
          this.#track(entry);
          reload = true;
        } else if (known) {
          known.summary = entry;
          if (!known.owned || entry.action === "install") this.#runs.delete(entry.id);
        }
      }
    }
    for (const run of this.active()) this.#failures.delete(run.summary.agent);
    if (reload) listAgents(this.source, true, true);
  }

  #refused(failure: Failure, run?: Run) {
    switch (failure.code) {
      case undefined:
        break;
      case errorCode.notFound:
      case errorCode.notAllowed:
        if (run) forgetOwner(run);
        this.refresh();
        break;
      case errorCode.setupBusy:
        this.refresh();
        break;
      case errorCode.invalidParams:
      case errorCode.unknownAgent:
      case errorCode.unsupported:
      case errorCode.agentUnavailable:
        listAgents(this.source, true, true);
    }
  }

  async start(params: Params<"agents.setupStart">, queues = false): Promise<Outcome<Run> | null> {
    const reason = this.reason(params.agent, params.action, queues);
    if (reason) return failed(reason);
    let lose!: () => void;
    const lost = new Promise<null>((resolve) => {
      lose = () => resolve(null);
    });
    const pending: PendingStart = { agent: params.agent, action: params.action, lost: lose };
    this.#starting = pending;
    if (params.action === "install") this.#failures.delete(params.agent);
    this.#notify();
    const result = await Promise.race([this.source.setupStart(params), lost]);
    if (!result || this.#starting !== pending)
      return pending.login?.interrupted ? ok(pending.login) : null;
    const known = result.ok && this.#runs.has(result.value.id);
    const run = result.ok ? this.#track(result.value) : undefined;
    if (run && !known && run.summary.state !== "running") {
      if (run.summary.action === "install") this.#installEnded(run);
      else void refreshAgents(this.source);
    }
    this.#starting = undefined;
    if (run) {
      run.owned = true;
      run.apiKey = params.apiKey;
    }
    if (!result.ok) {
      if (params.action === "install")
        this.#failures.set(params.agent, {
          reason: result.failure.message,
          log: "",
          refused: true,
        });
      this.#refused(result.failure);
    }
    this.#early.clear();
    for (const [id, item] of this.#runs) {
      if (item !== run && item.summary.state !== "running") this.#runs.delete(id);
    }
    this.#notify();
    return result.ok ? ok(run!) : result;
  }

  close(run: Run) {
    if (run.summary.action === "signIn") {
      forgetOwner(run);
    }
    if (run.summary.state !== "running") this.#runs.delete(run.summary.id);
  }

  async control(run: Run, input?: SetupAnswer) {
    const id = run.summary.id;
    const sending = input !== undefined;
    const on = this.#connection;
    const shared = !sending && run.summary.action === "install";
    if (
      (!run.owned && !shared) ||
      run.summary.state !== "running" ||
      run.stopping ||
      (sending && run.sending) ||
      this.#connection === undefined ||
      this.#connection !== this.#current()
    )
      return;
    run.error = undefined;
    if (sending) run.sending = true;
    else run.stopping = true;
    this.#notify();
    const result = await (sending
      ? this.source.setupInput({ run: id, ...input })
      : this.source.setupStop({ run: id }));
    if ((!run.owned && !shared) || run.summary.state !== "running" || on !== this.#connection)
      return;
    if (sending) run.sending = false;
    if (!result.ok) {
      if (!sending) run.stopping = false;
      run.error = result.failure.message;
      this.#refused(result.failure, run);
    }
    this.#notify();
  }
}
