import { randomUUID } from "node:crypto";
import { basename, dirname } from "node:path";
import {
  errorCode,
  maxActiveSetups,
  maxEndedSetups,
  type ParsedParams,
  type Result,
  type SetupRun,
} from "@whaleshark/protocol";
import type { AgentAdapter } from "../adapter.ts";
import type { AgentChecks } from "../agent-checks.ts";
import type { AgentEnvironments } from "../agent-environment.ts";
import { findProgram, pathFolders } from "../agent-program.ts";
import type { Transfers } from "../connection.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import type { Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { setupEnvironment, setupMessage, setupProgram, unsupported } from "./commands.ts";
import { SetupOutput } from "./output.ts";
import { SetupProcess } from "./process.ts";

type Peer = Pick<Call, "transfers" | "sendEvent">;
type Start = ParsedParams<"agents.setupStart">;
interface Options {
  sessions: Pick<Sessions, "adapter" | "hasRunningTurn">;
  checks: Pick<AgentChecks, "get" | "forget">;
  environments: Pick<AgentEnvironments, "get">;
  log: (line: string) => void;
  home: string;
  dataDir: string;
  models: { forget(id: string): void };
  clock: SessionClock;
}

interface Active {
  run: SetupRun;
  adapter: AgentAdapter;
  privateInput?: boolean;
  muted?: boolean;
  owner?: Transfers;
  output?: SetupOutput;
  process?: SetupProcess;
}

function busy(message: string) {
  return new MethodError(errorCode.setupBusy, message);
}

export class AgentSetups {
  #options: Options;
  #peers = new Map<Transfers, Peer["sendEvent"]>();
  #active = new Map<string, Active>();
  #ended = new Map<string, { run: SetupRun; owner?: WeakRef<Transfers>; timer: unknown }>();
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
  }

  connect(peer: Peer) {
    this.#peers.set(peer.transfers, peer.sendEvent);
    return () => {
      this.#peers.delete(peer.transfers);
      for (const active of this.#active.values()) {
        if (active.owner !== peer.transfers) continue;
        active.owner = undefined;
        if (!active.output) this.#active.delete(active.run.id);
        else if (active.run.action === "signIn") active.process?.stop();
      }
    };
  }

  #managing = new Set<string>();
  async providers(params: ParsedParams<"agents.setupProviders">) {
    const { sessions, environments, home, dataDir, checks, models } = this.#options;
    const { agent, action } = params;
    const signIn = sessions.adapter(agent).setup?.signIn;
    const providers = signIn?.providers;
    if (!providers || (!providers.canAdd && action !== "list")) throw unsupported("signIn");
    const env = setupEnvironment(await environments.get(), home);
    const program = signIn.program(env);
    if (!program) throw unsupported("signIn");
    if (
      this.#managing.has(agent) ||
      [...this.#active.values()].some((item) => item.run.agent === agent)
    )
      throw busy("This agent is being set up.");
    this.#managing.add(agent);
    try {
      return await providers.manage(params, program, env, dataDir);
    } finally {
      this.#managing.delete(agent);
      if (action !== "list") {
        checks.forget(agent);
        models.forget(agent);
      }
    }
  }

  async start(params: Start, call: Call) {
    const { checks, sessions, environments, home, clock } = this.#options;
    const { agent, action } = params;
    const adapter = sessions.adapter(agent);
    const install = action === "install";
    if (install ? !adapter.setup?.install?.command : !adapter.setup?.signIn)
      throw unsupported(action);
    const [{ state }, environment] = await Promise.all([checks.get(adapter), environments.get()]);
    if (install && (state === "ready" || state === "signed-out"))
      throw new MethodError(
        errorCode.invalidParams,
        setupMessage(adapter.name, "", " is already installed."),
      );
    if (!install && (state === "missing" || state === "outdated"))
      throw new MethodError(
        errorCode.agentUnavailable,
        setupMessage(adapter.name, "Install ", " first."),
      );
    const program = setupProgram(adapter, params, environment);
    const env = setupEnvironment(environment, home);
    if (this.#closed || !this.#peers.has(call.transfers))
      throw new MethodError(errorCode.notAllowed, "The connection has closed.");
    const others = [...this.#active.values()];
    if (this.#managing.has(agent)) throw busy("This agent is being set up.");
    if (others.some(({ run }) => run.agent === agent))
      throw busy(setupMessage(adapter.name, "", " is already being set up."));
    if (install && others.some(({ run }) => run.action === "install"))
      throw busy("Another agent is being installed. Wait for it to finish.");
    if (install && state !== "missing" && sessions.hasRunningTurn(agent))
      throw new MethodError(
        errorCode.sessionBusy,
        setupMessage(adapter.name, "A session of ", " is working. Wait for it to finish."),
      );
    if (others.length >= maxActiveSetups) throw busy("Too many setups are running.");

    const run: SetupRun = {
      id: randomUUID(),
      agent,
      action,
      state: "running",
      started: clock.now(),
      ended: null,
      exitCode: null,
      check: null,
    };
    const active: Active = { run, adapter, privateInput: params.apiKey, owner: call.transfers };
    this.#active.set(run.id, active);
    call.afterReply(() => this.#launch(active, program, env));
    return { run };
  }

  #launch(active: Active, program: ReturnType<typeof setupProgram>, env: Record<string, string>) {
    const { run } = active;
    const { home, log, clock } = this.#options;
    log(`Started setup ${run.id} ${run.agent} ${run.action}`);
    const output = new SetupOutput(run.action === "signIn", (text, link, replace) => {
      const data = { run: run.id, text, ...(link && { link }), ...(replace && { replace }) };
      for (const [peer, send] of this.#peers) {
        if (run.action === "install" || peer === active.owner) send("agents.setupOutput", data);
      }
    });
    active.output = output;
    try {
      const command =
        run.action === "install"
          ? findProgram("bash", pathFolders(env.PATH))
          : findProgram(basename(program.command), [dirname(program.command)]) && program.command;
      if (!command) throw new Error("No executable");
      active.process = new SetupProcess({
        command,
        args: program.args,
        env,
        cwd: home,
        clock,
        limitMs: 15 * 60_000,
        onText: (text) => {
          if (!active.muted) output.push(text);
        },
        onEnd: (code) => void this.#finish(active, code),
      });
    } catch {
      this.#changed(run);
      output.push("Whaleshark could not start the setup command.\n");
      void this.#finish(active, null);
      return;
    }
    this.#changed(run);
  }

  #changed(run: SetupRun) {
    const data = { run };
    for (const send of this.#peers.values()) send("agents.setupChanged", data);
  }

  #owned(id: string, call: Call) {
    const active = this.#active.get(id);
    const ended = this.#ended.get(id);
    if (!active && !ended) throw new MethodError(errorCode.notFound, "There is no such setup run.");
    if ((active?.owner ?? ended?.owner?.deref()) !== call.transfers)
      throw new MethodError(
        errorCode.notAllowed,
        "Only the starting connection can control this setup.",
      );
    const input = active?.process?.input;
    if (!active?.process || !input)
      throw new MethodError(errorCode.invalidParams, "This setup is no longer running.");
    return { active, process: active.process, input };
  }

  input(params: ParsedParams<"agents.setupInput">, call: Call) {
    const { active, input } = this.#owned(params.run, call);
    if (input.waiting) throw busy("Wait for the previous line to be written.");
    if (active.privateInput && params.text !== undefined) active.muted = true;
    const keys = { enter: "\r", up: "\x1b[A", down: "\x1b[B" };
    input.push(Buffer.from(params.key === undefined ? params.text + "\r" : keys[params.key]));
    return {};
  }

  stop(id: string, call: Call) {
    this.#owned(id, call).process.stop();
    return {};
  }

  async #finish(active: Active, exitCode: number | null) {
    if (this.#closed) return;
    const { checks, log, clock } = this.#options;
    const { adapter, run } = active;
    const outcome = active.process?.outcome;
    active.process = undefined;
    active.output?.end();
    checks.forget(adapter.id);
    if (adapter.setup?.signIn?.providers) this.#options.models.forget(adapter.id);
    const check = await checks.get(adapter);
    if (this.#closed) return;
    const summary: SetupRun = {
      ...run,
      ...(active.muted && !outcome && exitCode !== 0 && { apiKeyFailed: true as const }),
      ended: clock.now(),
      exitCode,
      check: check.state,
      state: outcome ?? (exitCode === 0 ? "succeeded" : "failed"),
    };
    this.#active.delete(run.id);
    active.output = undefined;
    if (this.#ended.size === maxEndedSetups) {
      const oldest = this.#ended.values().next().value!;
      clock.clearTimeout(oldest.timer);
      this.#ended.delete(oldest.run.id);
    }
    const timer = clock.setTimeout(() => this.#ended.delete(run.id), 10 * 60_000);
    this.#ended.set(run.id, {
      run: summary,
      owner: active.owner && new WeakRef(active.owner),
      timer,
    });
    log(`Ended setup ${run.id} ${summary.state} exit ${exitCode} check ${summary.check}`);
    this.#changed(summary);
  }

  list(): Result<"agents.setupRuns"> {
    const runs = [...this.#active.values()].map(({ run, output }) =>
      run.action === "install" ? { ...run, text: output?.text ?? "" } : run,
    );
    return { runs: [...runs, ...Array.from(this.#ended.values(), ({ run }) => run)] };
  }

  shutdown() {
    this.#closed = true;
    for (const active of this.#active.values()) active.process?.close();
    for (const entry of this.#ended.values()) this.#options.clock.clearTimeout(entry.timer);
    this.#active.clear();
    this.#ended.clear();
    this.#peers.clear();
  }
}
