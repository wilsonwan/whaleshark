import {
  errorCode,
  setupEvents,
  type Params,
  type SetupRun,
  type Result,
} from "@whaleshark/protocol";
import { listAgents } from "../new-session/agents";
import type { SessionSource, SetupEvent } from "../sessions/data";
import { failed, ok, type Failure, type Outcome } from "../sessions/project-actions";
import { append, blocked, type Action, type Output } from "./setup";

export interface Run {
  summary: SetupRun;
  text: string;
  link?: string;
  owned: boolean;
  interrupted?: boolean;
  missing?: boolean;
  sending?: boolean;
  stopping?: boolean;
  error?: string;
}

type Read = {
  install?: Run;
  before?: string;
  changed: Set<string>;
  output: Map<string, Output>;
};

function forgetOwner(run: Run) {
  run.owned = false;
  if (run.summary.action === "signIn") {
    run.text = "";
    run.link = undefined;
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
  #starting?: { agent: string };
  #early = new Map<string, Output>();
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
    if (status.state.machine === this.machine && status.state.state === "connected")
      return status.state.connection;
    return undefined;
  }

  #connect = () => {
    const next = this.#current();
    if (next === this.#connection) return;
    this.#connection = next;
    this.#read = undefined;
    this.#starting = undefined;
    this.#early.clear();
    for (const run of this.#runs.values()) {
      if (run.owned && run.summary.action === "signIn" && run.summary.state === "running")
        run.interrupted = true;
      forgetOwner(run);
    }
    this.status = "offline";
    this.error = undefined;
    if (next !== undefined) this.refresh();
    else this.#notify();
  };

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    if (this.#listeners.size === 1) {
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
      if (this.#listeners.size === 0) {
        this.#unsubscribe?.();
        this.#read = undefined;
        this.#early.clear();
        this.#starting = undefined;
        for (const run of this.#runs.values())
          if (run.summary.action === "signIn") forgetOwner(run);
      }
    };
  };

  active() {
    return [...this.#runs.values()].filter(
      (run) => run.summary.state === "running" && !run.missing,
    );
  }

  reason(agent: string, action: Action) {
    if (this.#connection === undefined || this.#connection !== this.#current())
      return "Connect to the machine first.";
    if (this.status !== "ready") return "Waiting for the list of setups.";
    if (this.#starting) return "Waiting for setup to start.";
    return blocked(
      this.active().map((run) => run.summary),
      agent,
      action,
    );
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
      this.#write(run, early);
    }
    return run;
  }

  #write(run: Run, output: Output) {
    const login = run.summary.action === "signIn";
    if (login && !run.owned && this.#starting?.agent !== run.summary.agent) return;
    run.text = append(run.text, output);
    if (login && output.link) run.link = output.link;
  }

  #event = (event: SetupEvent) => {
    if (this.#connection === undefined || this.#current() !== this.#connection) return;
    if (event.name === "agents.setupChanged") {
      const { run } = event.data;
      this.#read?.changed.add(run.id);
      const tracked = this.#track(run);
      if (run.state !== "running") {
        if (this.#starting?.agent !== run.agent && (run.action === "install" || !tracked.owned))
          this.#runs.delete(run.id);
        listAgents(this.source, true);
      }
    } else {
      const parsed = setupEvents["agents.setupOutput"].data.safeParse(event.data);
      if (!parsed.success) return;
      const output = parsed.data;
      const run = this.#runs.get(output.run);
      if (run?.summary.state === "running") this.#write(run, output);
      const held =
        !run && this.#starting
          ? this.#early
          : run?.summary.action !== "signIn" && !this.#read?.changed.has(output.run)
            ? this.#read?.output
            : undefined;
      if (held) {
        const previous = held.get(output.run);
        held.set(output.run, {
          run: output.run,
          text: append(previous?.text ?? "", output),
          link: output.link ?? previous?.link,
          replace:
            previous?.replace ||
            (output.replace && !previous?.text.includes("\n") ? true : undefined),
        });
      }
    }
    this.#notify();
  };

  refresh = () => {
    if (this.#read || this.#connection === undefined || this.#current() !== this.#connection)
      return;
    const install = this.active().find((run) => run.summary.action === "install");
    const read: Read = { install, before: install?.text, changed: new Set(), output: new Map() };
    this.#read = read;
    this.error = undefined;
    this.status = "loading";
    this.#notify();
    void this.source.setupRuns().then((result) => {
      if (read !== this.#read) return;
      this.#read = undefined;
      if (!result.ok && result.failure.code !== errorCode.unknownMethod) {
        this.status = "failed";
        this.error = result.failure.message;
      } else {
        this.status = result.ok ? "ready" : "unsupported";
        this.#reconcile(read, result.ok ? result.value : []);
      }
      this.#notify();
    });
  };

  #reconcile(read: Read, snapshot: Result<"agents.setupRuns">["runs"]) {
    let reload = false;
    for (const run of this.active()) {
      const id = run.summary.id;
      if (read.changed.has(id)) continue;
      const entry = snapshot.find((item) => item.id === id);
      if (entry?.state === "running") continue;
      if (entry) run.summary = entry;
      else {
        run.missing = true;
        forgetOwner(run);
      }
      this.#runs.delete(id);
      reload = true;
    }
    for (const { text, ...entry } of snapshot) {
      if (entry.state !== "running" || read.changed.has(entry.id)) continue;
      const run = this.#track(entry);
      if (entry.action !== "install") continue;
      const output = read.output.get(entry.id);
      const history = text ?? "";
      const unchanged = read.install === run && read.before === history;
      const included = !unchanged && output?.text && history.endsWith(output.text);
      run.text = output && !included ? append(history, output) : history;
    }
    if (reload) listAgents(this.source, true);
  }

  #refused(failure: Failure, run?: Run) {
    switch (failure.code) {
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
        listAgents(this.source, true);
    }
  }

  async start(params: Params<"agents.setupStart">): Promise<Outcome<Run> | null> {
    const reason = this.reason(params.agent, params.action);
    if (reason) return failed(reason);
    const pending = { agent: params.agent };
    this.#starting = pending;
    this.#notify();
    const result = await this.source.setupStart(params);
    if (this.#starting !== pending) return null;
    const known = result.ok && this.#runs.has(result.value.id);
    const run = result.ok ? this.#track(result.value) : undefined;
    if (run && !known && run.summary.state !== "running") listAgents(this.source, true);
    this.#starting = undefined;
    if (run) run.owned = true;
    if (!result.ok) this.#refused(result.failure);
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
      this.#read?.output.delete(run.summary.id);
    }
    if (run.summary.state !== "running") this.#runs.delete(run.summary.id);
  }

  async control(run: Run, text?: string) {
    const id = run.summary.id;
    const sending = text !== undefined;
    if (
      !run.owned ||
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
      ? this.source.setupInput({ run: id, text })
      : this.source.setupStop({ run: id }));
    if (!run.owned || run.summary.state !== "running") return;
    if (sending) run.sending = false;
    if (!result.ok) {
      if (!sending) run.stopping = false;
      run.error = result.failure.message;
      this.#refused(result.failure, run);
    }
    this.#notify();
  }
}
