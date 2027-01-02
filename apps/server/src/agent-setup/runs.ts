import type { DatabaseSync } from "node:sqlite";
import { AgentReleases, day, newerVersion, type ReleaseSource } from "./releases.ts";
import { DailyUpdates } from "./daily.ts";
import { randomUUID } from "node:crypto";
import { basename, dirname } from "node:path";
import {
  errorCode,
  maxActiveSetups,
  maxEndedSetups,
  maxSetupLogBytes,
  type ParsedParams,
  type Result,
  type SetupRun,
} from "@whaleshark/protocol";
import type { AgentAdapter } from "../adapter.ts";
import type { AgentChecks, CheckedAgent, SignInEnvironment } from "../agent-checks.ts";
import type { AgentEnvironments } from "../agent-environment.ts";
import { programs } from "../program.ts";
import { findOnPath, findProgram } from "../agent-program.ts";
import type { Transfers } from "../connection.ts";
import { MethodError } from "../method-error.ts";
import { providerName } from "../provider-names.ts";
import type { Call } from "../methods.ts";
import type { Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import {
  installEnvironment,
  setupMessage,
  setupProgram,
  unsupported,
  windowsPowerShell,
} from "./commands.ts";
import { installed, installFailure } from "./failure.ts";
import { InstallProcess } from "./install-process.ts";
import { SetupOutput } from "./output.ts";
import { SetupProcess } from "./process.ts";
import { SetupSteps } from "./steps.ts";

type Peer = Pick<Call, "transfers" | "sendEvent">;
type Start = ParsedParams<"agents.setupStart">;
type AcpSetup = Awaited<ReturnType<import("../custom-acp.ts").CustomAcp["setup"]>>;
interface Options {
  acp?: (agent: string, id: string) => Promise<AcpSetup>;
  db: DatabaseSync;
  adapters: readonly AgentAdapter[];
  enabled: () => boolean;
  checksEnabled: () => boolean;
  releaseSource?: ReleaseSource;
  removed: (agent: string) => boolean;
  sessions: Pick<Sessions, "adapter" | "hasAgentWork" | "hasRunningTurn" | "reopenAgents">;
  checks: Pick<AgentChecks, "refresh" | "get" | "forget" | "saw">;
  signInEnvironment: SignInEnvironment;
  environments: Pick<AgentEnvironments, "get" | "afterInstall">;
  log: (line: string) => void;
  home: string;
  dataDir: string;
  limits: { forget(id: string): void };
  models: { forget(id: string): void };
  clock: SessionClock;
}

type Program = ReturnType<typeof setupProgram>;

interface Active {
  acp?: AcpSetup;
  controller?: AbortController;
  timedOut?: boolean;
  run: SetupRun;
  adapter: AgentAdapter;
  program: Program;
  env: Record<string, string>;
  /** Whether it replaces an agent that is there, which no session may be using. */
  update: boolean;
  previous: CheckedAgent;
  automatic: boolean;
  release?: string;
  confirming?: boolean;
  /** Whether its starter has the reply. */
  admitted?: boolean;
  ending?: boolean;
  privateInput?: boolean;
  muted?: boolean;
  owner?: Transfers;
  output?: SetupOutput;
  steps?: SetupSteps;
  process?: SetupProcess;
  install?: InstallProcess;
}

interface Ended {
  run: SetupRun & { log?: string };
  owner?: WeakRef<Transfers>;
  timer: unknown;
}

/** With its proper name, where the agent gave none and the server knows one. */
function named<Row extends { id: string; name?: string }>(row: Row) {
  if (row.name) return row;
  const name = providerName(row.id);
  return name === row.id ? row : { ...row, name };
}

function busy(message: string) {
  return new MethodError(errorCode.setupBusy, message);
}

function notRunning() {
  return new MethodError(errorCode.invalidParams, "This setup is no longer running.");
}

function sessionWorking(adapter: AgentAdapter) {
  return setupMessage(adapter.name, "A session of ", " is working. Wait for it to finish.");
}

const keys = {
  enter: "\r",
  up: "\x1b[A",
  down: "\x1b[B",
  left: "\x1b[D",
  right: "\x1b[C",
  tab: "\t",
  escape: "\x1b",
};

export class AgentSetups {
  #options: Options;
  #peers = new Map<Transfers, Peer["sendEvent"]>();
  #active = new Map<string, Active>();
  #ended = new Map<string, Ended>();
  #closed = false;

  readonly daily: DailyUpdates;
  readonly releases: AgentReleases;

  constructor(options: Options) {
    this.#options = options;
    this.releases = new AgentReleases({
      ...options,
      enabled: options.checksEnabled,
      source: options.releaseSource,
      check: (adapter) => options.checks.get(adapter),
    });
    this.daily = new DailyUpdates({
      ...options,
      enabled: () => options.enabled() && options.checksEnabled(),
      busy: (except) =>
        [...this.#active.keys()].some((id) => id !== except) ||
        this.#managing.size > 0 ||
        options.adapters.some(({ id }) => options.sessions.hasAgentWork(id)),
      attempt: async (agent) => !!(await this.#start({ agent, action: "install" })),
    });
    this.daily.schedule();
  }

  connect(peer: Peer) {
    this.#peers.set(peer.transfers, peer.sendEvent);
    return () => {
      this.#peers.delete(peer.transfers);
      for (const active of this.#active.values()) {
        if (active.owner !== peer.transfers) continue;
        active.owner = undefined;
        if (!active.admitted) this.#active.delete(active.run.id);
        else if (active.run.action === "signIn") {
          active.process?.stop();
          active.controller?.abort();
        }
      }
      this.#installNext();
    };
  }

  #managing = new Set<string>();
  async providers(params: ParsedParams<"agents.setupProviders">) {
    const { sessions, environments, signInEnvironment, dataDir, checks, models } = this.#options;
    const { agent, action } = params;
    const signIn = sessions.adapter(agent).setup?.signIn;
    const providers = signIn?.providers;
    if (!providers || (!providers.canAdd && action !== "list")) throw unsupported("signIn");
    const { env, lookup } = signInEnvironment(agent, await environments.get());
    const program = signIn.program(lookup);
    if (!program) throw unsupported("signIn");
    if (
      this.#managing.has(agent) ||
      [...this.#active.values()].some((item) => item.run.agent === agent)
    )
      throw busy("This agent is being set up.");
    this.#managing.add(agent);
    try {
      const { providers: rows } = await providers.manage(params, program, env, dataDir);
      return { providers: rows.map(named) };
    } finally {
      this.#managing.delete(agent);
      if (action !== "list") {
        checks.forget(agent);
        models.forget(agent);
        this.#options.limits.forget(agent);
        this.#reopen(agent, "the providers of its agent changed");
        this.modelsChanged(agent);
      }
    }
  }

  /** Tells every connection to read the agent's models again. The end of a run says it too. */
  modelsChanged(agent: string) {
    for (const send of this.#peers.values()) send("agents.modelsChanged", { agent });
  }

  /** An agent that is open keeps the program and the sign-in it started with. */
  #reopen(agent: string, reason: string) {
    this.#options.sessions.reopenAgents((record) => record.agent === agent, reason);
  }

  async start(params: Start, call: Call) {
    return (await this.#start(params, call))!;
  }

  async #start(params: Start, call?: Call) {
    const { checks, sessions, environments, home, clock } = this.#options;
    const { agent, action } = params;
    const adapter = sessions.adapter(agent);
    const install = action === "install";
    const acp = params.acpMethod ? await this.#options.acp?.(agent, params.acpMethod) : undefined;
    if (
      params.acpMethod ? !acp : install ? !adapter.setup?.install?.command : !adapter.setup?.signIn
    )
      throw unsupported(action);
    if (!call || (install && this.releases.hasResult(agent)))
      await this.releases.lookup(adapter, false);
    const [previous, environment] = await Promise.all([
      install && this.releases.supports(agent) ? checks.refresh(adapter) : checks.get(adapter),
      environments.get(),
    ]);
    const { state } = previous;
    const update = install ? this.releases.update(agent, previous, !call) : undefined;
    const release = update?.version;
    const working = state === "ready" || state === "signed-out";
    if (!call) {
      if (!this.daily.idle || this.#options.removed(agent)) return;
      if (update) {
        if (
          (!working && state !== "outdated") ||
          !this.daily.eligible(agent, update.version, update.firstSeen + day)
        )
          return;
      } else if (
        state !== "outdated" ||
        this.releases.result(agent, previous)?.latestVersion ||
        this.daily.failed(agent, previous.version)
      )
        return;
    }
    if (install && working && !release)
      throw new MethodError(
        errorCode.invalidParams,
        setupMessage(adapter.name, "", " is already installed."),
      );
    if (!install && (state === "missing" || state === "outdated"))
      throw new MethodError(
        errorCode.agentUnavailable,
        setupMessage(adapter.name, "Install ", " first."),
      );
    const signIn = this.#options.signInEnvironment(agent, environment);
    const program: Program = acp
      ? { command: acp.command, args: acp.args }
      : setupProgram(adapter, params, signIn.lookup, state, previous.program, programs.windows);
    const env = install
      ? installEnvironment(environment, home, program.env, programs.windows)
      : signIn.env;
    if (this.#closed || (call && !this.#peers.has(call.transfers)))
      throw new MethodError(errorCode.notAllowed, "The connection has closed.");
    const others = [...this.#active.values()];
    if (this.#managing.has(agent)) throw busy("This agent is being set up.");
    const same = others.find(({ run }) => run.agent === agent);
    if (same && install && same.run.action === "install") return { run: same.run };
    if (same) throw busy(setupMessage(adapter.name, "", " is already being set up."));
    if (install && state !== "missing" && sessions.hasRunningTurn(agent))
      throw new MethodError(errorCode.sessionBusy, sessionWorking(adapter));
    const waiting = install && others.some(({ run }) => run.action === "install");
    if (!waiting && others.filter(({ run }) => !run.waiting).length >= maxActiveSetups)
      throw busy("Too many setups are running.");

    const run: SetupRun = {
      id: randomUUID(),
      agent,
      action,
      state: "running",
      started: clock.now(),
      ended: null,
      exitCode: null,
      check: null,
      ...(waiting && { waiting }),
    };
    const active: Active = {
      run,
      adapter,
      program,
      acp,
      env: acp?.env ?? env,
      update: state !== "missing",
      previous,
      privateInput: params.apiKey,
      owner: call?.transfers,
      automatic: !call,
      release,
    };
    this.#active.set(run.id, active);
    const admit = () => {
      if (!this.#active.has(run.id)) return;
      active.admitted = true;
      if (active.run.waiting) this.#changed(active.run);
      if (install) this.#installNext();
      else this.#launch(active);
    };
    if (call) call.afterReply(admit);
    else admit();
    return { run };
  }

  /** One install at a time: installers change the same shell profiles and npm folders. */
  #installNext() {
    const next = [...this.#active.values()].find(({ run }) => run.action === "install");
    if (this.#closed || !next?.admitted || next.output || next.ending) return;
    if (next.confirming) return;
    if (next.run.waiting) {
      next.confirming = true;
      void this.#options.checks.refresh(next.adapter).then((check) => {
        if (next.ending || this.#closed) return;
        this.#launch(next, check);
      });
      return;
    }
    this.#launch(next);
  }

  #launch(active: Active, check = active.previous) {
    if (active.run.waiting) {
      const { waiting: _waiting, ...run } = active.run;
      active.run = { ...run, started: this.#options.clock.now() };
    }
    const { run, env, program } = active;
    const { home, log, clock, sessions } = this.#options;
    log(`Started setup ${run.id} ${run.agent} ${run.action}`);
    const output = new SetupOutput(run.action === "signIn", (text, link, replace) => {
      const data = { run: run.id, text, ...(link && { link }), ...(replace && { replace }) };
      for (const [peer, send] of this.#peers) {
        if (run.action === "install" || peer === active.owner) send("agents.setupOutput", data);
      }
    });
    active.output = output;
    if (run.action === "signIn")
      active.steps = new SetupSteps({
        clock,
        onStep: (step) => {
          if (active.owner)
            this.#peers.get(active.owner)?.("agents.setupStep", { run: run.id, ...step });
        },
      });
    this.#changed(run);
    if (active.automatic && !this.daily.canLaunch(run.id)) {
      this.daily.postpone(run.agent);
      active.output = undefined;
      void this.#finish(active, null);
      return;
    }
    if (active.update && run.action === "install" && sessions.hasRunningTurn(run.agent)) {
      void this.#finish(active, null, sessionWorking(active.adapter));
      return;
    }
    if (
      run.action === "install" &&
      !active.release &&
      (check.state === "ready" || check.state === "signed-out")
    ) {
      void this.#finish(
        active,
        null,
        "This agent is already installed. Check again before updating.",
      );
      return;
    }
    if (active.release) {
      const update = this.releases.update(run.agent, check, active.automatic);
      if (
        update?.version !== active.release ||
        check.program?.command !== active.previous.program?.command ||
        check.version !== active.previous.version
      ) {
        void this.#finish(
          active,
          null,
          "The available update changed. Check again before updating.",
        );
        return;
      }
    }
    const options = {
      args: program.args,
      env,
      cwd: home,
      clock,
      onText: (text: string) => {
        if (!active.muted) output.push(text);
        active.steps?.push(text);
      },
      onEnd: (code: number | null) => void this.#finish(active, code),
    };
    try {
      if (active.acp?.authenticate) {
        const controller = new AbortController();
        active.controller = controller;
        const timer = clock.setTimeout(() => {
          active.timedOut = true;
          controller.abort();
        }, 90_000);
        void active.acp.authenticate(controller.signal, options.onText).then(
          () => {
            clock.clearTimeout(timer);
            options.onEnd(0);
          },
          () => {
            clock.clearTimeout(timer);
            options.onEnd(1);
          },
        );
        return;
      }
      const command = active.acp
        ? program.command
        : run.action === "install"
          ? findOnPath(programs.windows ? windowsPowerShell : "bash", env)
          : programs.windows
            ? findOnPath(program.command, env)
            : findProgram(basename(program.command), [dirname(program.command)]) && program.command;
      if (!command) throw new Error("No executable");
      if (run.action === "install")
        active.install = new InstallProcess({ ...options, id: run.id, command });
      else active.process = new SetupProcess({ ...options, command, limitMs: 15 * 60_000 });
    } catch {
      output.push("Whaleshark could not start the setup command.\n");
      void this.#finish(active, null);
    }
  }

  #changed(run: SetupRun) {
    const data = { run };
    for (const send of this.#peers.values()) send("agents.setupChanged", data);
  }

  #find(id: string) {
    const active = this.#active.get(id);
    const ended = this.#ended.get(id);
    if (!active && !ended) throw new MethodError(errorCode.notFound, "There is no such setup run.");
    return { active, ended };
  }

  #owned(id: string, call: Call) {
    const { active, ended } = this.#find(id);
    if ((active?.owner ?? ended?.owner?.deref()) !== call.transfers)
      throw new MethodError(
        errorCode.notAllowed,
        "Only the starting connection can control this setup.",
      );
    const input = active?.process?.input;
    if (!active?.process || !input) throw notRunning();
    return { active, process: active.process, input };
  }

  /** An install takes no input. An older app may still send some, which is dropped. */
  input(params: ParsedParams<"agents.setupInput">, call: Call) {
    if (this.#find(params.run).active?.run.action === "install") return {};
    const { active, input } = this.#owned(params.run, call);
    if (input.waiting) throw busy("Wait for the previous line to be written.");
    if (active.privateInput && params.text !== undefined) active.muted = true;
    if ("choice" in params) {
      const typed = active.steps?.keys(params.step, params.choice);
      if (!typed) throw new MethodError(errorCode.invalidParams, "The question has changed.");
      input.push(Buffer.from(typed));
    } else if (params.key !== undefined) input.push(Buffer.from(keys[params.key]));
    else input.push(Buffer.from(params.raw ? params.text : params.text + "\r"));
    if ("choice" in params || params.key === "enter" || (params.text && !params.raw))
      active.steps?.answered();
    return {};
  }

  /** Everyone sees an install and may stop it. A sign-in belongs to the connection that started it. */
  stop(id: string, call: Call) {
    const { active, ended } = this.#find(id);
    if ((active ?? ended)?.run.action !== "install") {
      if (active?.controller && active.owner === call.transfers) {
        active.controller.abort();
        return {};
      }
      this.#owned(id, call).process.stop();
      return {};
    }
    if (!active) throw notRunning();
    if (active.install) active.install.stop();
    else if (!active.output && !active.ending) void this.#finish(active, null);
    return {};
  }

  /** `refusal` is why an install did not run. An install without a process was stopped. */
  async #finish(active: Active, exitCode: number | null, refusal?: string) {
    if (this.#closed) return;
    active.ending = true;
    const { log, clock } = this.#options;
    const { adapter, output, update } = active;
    const { waiting: _waiting, ...run } = active.run;
    const install = run.action === "install";
    const outcome = active.timedOut
      ? "timed-out"
      : active.controller?.signal.aborted
        ? "stopped"
        : (active.install?.outcome ?? active.process?.outcome);
    active.install = active.process = undefined;
    output?.end();
    await active.steps?.end(exitCode !== 0 && !outcome && !active.muted);
    if (install) await this.#options.environments.afterInstall();
    const verified =
      !active.acp || (exitCode === 0 && !outcome && (await active.acp.verify().catch(() => false)));
    const signedIn = !install && exitCode === 0 && !outcome && verified;
    const check = await this.#checkAgain(adapter, install && !outcome && !refusal, signedIn);
    this.#options.models.forget(adapter.id);
    if (signedIn) this.#options.limits.forget(adapter.id);
    if (this.#closed) return;
    const stopped = install && (outcome === "stopped" || !output);
    const changedVersion =
      active.previous.program !== undefined &&
      active.previous.program.command === check.program?.command &&
      active.previous.version !== null &&
      check.version !== active.previous.version;
    const unchanged = active.release && !newerVersion(check.version, active.previous.version);
    const succeeded = install
      ? !unchanged &&
        installed(check) &&
        !refusal &&
        !outcome &&
        (!update || exitCode === 0 || changedVersion)
      : exitCode === 0 && verified;
    if (
      succeeded &&
      !outcome &&
      (!active.automatic || !this.#options.sessions.hasAgentWork(adapter.id))
    )
      this.#reopen(adapter.id, install ? "its agent was updated" : "its agent was signed in");
    const state = stopped
      ? "stopped"
      : outcome
        ? outcome === "stalled"
          ? "timed-out"
          : outcome
        : succeeded
          ? "succeeded"
          : "failed";
    const text = output?.last(maxSetupLogBytes) ?? "";
    const failed = install && (state === "failed" || state === "timed-out");
    const summary: SetupRun = {
      ...run,
      ...(active.muted && !outcome && exitCode !== 0 && { apiKeyFailed: true as const }),
      ...(failed && {
        reason:
          refusal ??
          (unchanged && exitCode === 0 && !outcome && installed(check)
            ? "The installer finished without updating the installed version. Open Details and try again."
            : installFailure({
                name: adapter.name,
                update,
                outcome: outcome === "stopped" ? undefined : outcome,
                exitCode,
                log: text,
                check,
              })),
      }),
      ended: clock.now(),
      exitCode,
      check: check.state,
      state,
    };
    this.#active.delete(run.id);
    active.output = undefined;
    if (this.#ended.size === maxEndedSetups) {
      const oldest = this.#ended.values().next().value!;
      clock.clearTimeout(oldest.timer);
      this.#ended.delete(oldest.run.id);
    }
    const timer = clock.setTimeout(() => this.#ended.delete(run.id), 10 * 60_000);
    const listed = failed ? { ...summary, log: text } : summary;
    this.#ended.set(run.id, {
      run: listed,
      owner: active.owner && new WeakRef(active.owner),
      timer,
    });
    log(`Ended setup ${run.id} ${summary.state} exit ${exitCode} check ${summary.check}`);
    if (install)
      this.daily.ended(listed, active.previous.version, active.automatic, active.release);
    this.#changed(summary);
    this.#installNext();
  }

  /** The first start of a program that was just written can take longer than a check waits. */
  async #checkAgain(
    adapter: AgentAdapter,
    patient: boolean,
    signedIn: boolean,
  ): Promise<CheckedAgent> {
    const { checks } = this.#options;
    checks.forget(adapter.id);
    if (signedIn) checks.saw(adapter.id, "signed-in");
    const check = await checks.get(adapter);
    if (!patient || check.state !== "unknown" || check.version !== null) return check;
    checks.forget(adapter.id);
    return checks.get(adapter);
  }

  get busy(): boolean {
    return this.#active.size > 0;
  }

  list(): Result<"agents.setupRuns"> {
    const active = [...this.#active.values()];
    const waiting = active.filter(({ run }) => run.waiting).map(({ run }) => run);
    const runs = active
      .filter(({ run }) => !run.waiting)
      .map(({ run, output }) =>
        run.action === "install" ? { ...run, text: output?.text ?? "" } : run,
      );
    const ended = Array.from(this.#ended.values(), ({ run }) => run);
    const saved = this.daily.failures.filter(
      (failure) =>
        !ended.some((run) => run.id === failure.id) &&
        !active.some(({ run }) => run.agent === failure.agent),
    );
    return {
      runs: [...runs, ...[...saved, ...ended].slice(-maxEndedSetups)],
      ...(waiting.length > 0 && { waiting }),
    };
  }

  shutdown() {
    this.#closed = true;
    this.daily.close();
    this.releases.close();
    for (const active of this.#active.values()) {
      active.controller?.abort();
      active.process?.close();
      active.install?.close();
      void active.steps?.end(false);
    }
    for (const entry of this.#ended.values()) this.#options.clock.clearTimeout(entry.timer);
    this.#active.clear();
    this.#ended.clear();
    this.#peers.clear();
  }
}
