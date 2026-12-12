import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  PROTOCOL_VERSION,
  RequestError,
  type ClientCapabilities,
  type CreateElicitationResponse,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import type { Answer as PersonAnswer, PermissionMode } from "@whaleshark/protocol";
import type {
  AdapterOpenOptions,
  AdapterSession,
  AgentAdapter,
  ModeSwitch,
  ModelSwitch,
} from "./adapter.ts";
import { noFacts, readId, readInitialize, readSessionId, type AgentFacts } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { AcpModes, offeredModes } from "./acp-modes.ts";
import { AcpRequests } from "./acp-requests.ts";
import { isObject } from "./acp-updates.ts";
import { AcpMapping, promptAnswerEnd, toolId } from "./acp-mapping.ts";
import { AcpLink, RequestTimedOut, TooManyRequests, type RpcId } from "./acp-stream.ts";
import { acpTexts } from "./acp-texts.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import {
  checkFolder,
  spawnAgentProcess,
  type AgentProcess,
  type ProcessExit,
} from "./agent-process.ts";
import { findProgram, pathFolders } from "./agent-program.ts";
import {
  compareVersions,
  formatVersion,
  minimumVersions,
  readExitCode,
  readProgramVersion,
  type Version,
} from "./agent-versions.ts";
import { serverApp } from "./app.ts";
import { cutString } from "./item-size.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export interface AcpProgram {
  command: string;
  args: readonly string[];
}

export interface AcpOptions {
  /** Called each time a process is about to start and each time the agent is checked. */
  locate?: (env: AgentEnvironment) => AcpProgram | undefined;
  clock?: SessionClock;
  versions?: Readonly<Record<string, Version>>;
}

export const clientCapabilities = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  elicitation: { form: {} },
  auth: { terminal: false },
  session: { notices: {} },
} satisfies ClientCapabilities;

export const initializeMs = 10_000;
export const requestMs = 30_000;
export const closeMs = 2_000;
export const turnGapMs = 1_000;
const maxErrorLength = 2000;

/** ACP keeps method names that begin with an underscore for extensions, so an agent refuses it. */
const gapMethod = "_whaleshark/turn";

const authenticationRequired = -32000;
const resourceNotFound = -32002;

const homeOf = (env: AgentEnvironment): string =>
  env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();

export function locateProgram(hooks: AcpHooks, env: AgentEnvironment): AcpProgram | undefined {
  const command = findProgram(hooks.program.file, [
    ...pathFolders(env.PATH),
    join(homeOf(env), ".local", "bin"),
    ...(hooks.program.folders ?? []),
  ]);
  return command === undefined ? undefined : { command, args: [] };
}

export function acpAdapter(hooks: AcpHooks, options: AcpOptions = {}): AgentAdapter {
  hooks = { ...hooks };
  if (hooks.clientMeta !== undefined) {
    const encoded = JSON.stringify(hooks.clientMeta);
    const clientMeta: unknown =
      encoded && Buffer.byteLength(encoded) <= 4096 ? JSON.parse(encoded) : undefined;
    if (!isRecord(hooks.clientMeta) || !isRecord(clientMeta))
      throw new Error("ACP client metadata must be a JSON object of at most 4 KiB");
    hooks = { ...hooks, clientMeta };
  }
  const clock = options.clock ?? systemSessionClock;
  const versions = options.versions ?? minimumVersions;
  if (!Object.hasOwn(versions, hooks.minimumVersion)) {
    throw new Error(`The minimum versions have no entry ${hooks.minimumVersion}`);
  }
  const minimum = (versions as Readonly<Record<string, Version>>)[hooks.minimumVersion] as Version;
  const locate = options.locate ?? ((env: AgentEnvironment) => locateProgram(hooks, env));
  const { name } = hooks;
  const readVersion = hooks.readVersion ?? readProgramVersion;
  return {
    id: hooks.id,
    ...(hooks.setup && {
      setup: {
        install: hooks.setup.install,
        ...(hooks.setup.signIn && { signIn: { program: locate, args: hooks.setup.signIn.args } }),
      },
    }),
    name,
    permissionModes: offeredModes(hooks),
    capabilities: {
      models: false,
      compact: false,
      contextUsage: false,
      limits: false,
      limitStop: false,
      spendReset: false,
      subagents: false,
      stopSubagent: false,
      relayedServers: false,
      steer: false,
      commands: false,
      images: false,
      files: false,
    },
    listModels: async () => [],
    async open(open) {
      const program = locate(open.env);
      if (program === undefined) throw new Error(acpTexts.notInstalled(name));
      const isolation = open.trusted ? undefined : (hooks.untrusted ?? "refuse");
      if (isolation === "refuse") throw new Error(acpTexts.untrusted(name));
      checkFolder(open.folder);
      const version = await readVersion({
        command: program.command,
        args: [...program.args, ...(isolation?.args ?? [])],
        env: open.env,
        cwd: open.folder,
        clock,
      });
      if (version === undefined) throw new Error(acpTexts.unreadableVersion(name));
      if (compareVersions(version, minimum) < 0) {
        throw new Error(acpTexts.tooOld(name, formatVersion(version), formatVersion(minimum)));
      }
      open.log(
        `Starting ${hooks.id} ${formatVersion(version)} at ${program.command} for session ${open.sessionId}`,
      );
      return new AcpSession(open, program, hooks, clock);
    },
    async check({ env, signal }) {
      const program = locate(env);
      if (program === undefined) {
        return { state: "missing", version: null, message: acpTexts.missing(name) };
      }
      const run = { command: program.command, env, cwd: homeOf(env), clock, signal };
      const version = await readVersion({ ...run, args: program.args });
      if (version === undefined) {
        return { state: "unknown", version: null, message: acpTexts.unknownVersion(name) };
      }
      const found = formatVersion(version);
      if (compareVersions(version, minimum) < 0) {
        const message = acpTexts.outdated(name, found, formatVersion(minimum));
        return { state: "outdated", version: found, message };
      }
      const { signedIn } = hooks;
      if (signedIn === undefined) return { state: "ready", version: found };
      const code = await readExitCode({ ...run, args: [...program.args, ...signedIn.args] });
      if (code !== undefined && signedIn.signedIn.includes(code)) {
        return { state: "ready", version: found };
      }
      if (code !== undefined && signedIn.signedOut.includes(code)) {
        return { state: "signed-out", version: found, message: acpTexts.signedOut(name) };
      }
      const message = acpTexts.unknownSignIn(name, hooks.program.file, signedIn);
      return { state: "unknown", version: found, message };
    },
  };
}

class AcpFailure extends Error {}

type Phase =
  | { type: "idle" }
  | { type: "opening" }
  | { type: "ready" }
  | { type: "between" }
  | { type: "prompting"; cancelSent: boolean }
  | { type: "closed" }
  | { type: "exited" };

type Answered = { result: unknown } | { error: { code: number; message: string } };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

class AcpSession implements AdapterSession {
  #open: AdapterOpenOptions;
  #program: AcpProgram;
  #hooks: AcpHooks;
  #clock: SessionClock;
  #mapping: AcpMapping;
  #phase: Phase = { type: "idle" };
  #link: AcpLink | undefined;
  #agent: AgentProcess | undefined;
  #sessionId: string | undefined;
  #facts: AgentFacts = noFacts;
  readonly #modes: AcpModes;
  readonly #requests: AcpRequests;
  #switching?: Promise<ModeSwitch>;
  #restoring?: Promise<void>;
  #opened = false;
  #opening: Promise<AcpFailure | undefined> | undefined;
  #stopAsked = false;
  #prompted = false;
  #answersBetween = true;
  #deliberate = false;
  #cancelling?: Promise<void>;
  #closing: Promise<void> | undefined;
  #outputEnded = false;
  #exit: ProcessExit | undefined;
  #exitReported = false;
  #exited: Promise<void>;
  #resolveExited: () => void = () => {};

  constructor(open: AdapterOpenOptions, program: AcpProgram, hooks: AcpHooks, clock: SessionClock) {
    this.#open = open;
    this.#program = program;
    this.#hooks = hooks;
    this.#clock = clock;
    this.#modes = new AcpModes(hooks, open.mode, clock);
    this.#exited = new Promise((resolve) => (this.#resolveExited = resolve));
    this.#mapping = new AcpMapping(hooks, {
      report: (event) => open.report(event),
      drop: (reason) => open.drop(reason),
      log: (line) => open.log(`${line} in session ${open.sessionId}`),
    });
    this.#requests = new AcpRequests(
      {
        name: hooks.name,
        report: (event) => open.report(event),
        log: (line) => open.log(`${hooks.id} ${line} in session ${open.sessionId}`),
        overflow: () => this.#fail(acpTexts.overflow(hooks.name)),
        verified: () => this.#modes.verified,
      },
      this.#mapping,
    );
  }

  async startTurn(text: string): Promise<void> {
    const opening = this.#phase.type === "idle";
    if (opening) {
      this.#mapping.beginTurn();
      this.#opening = this.#runOpen();
    }
    const failure = await this.#opening;
    if (failure !== undefined) throw new Error(failure.message);
    const { type } = this.#phase;
    if (type === "closed") return;
    if (type !== "ready") throw new Error(acpTexts.didNotStart(this.#hooks.name));
    if (this.#prompted && !(await this.#passUpdatesOfLastTurn())) return;
    if (!opening) this.#mapping.beginTurn();
    while (this.#switching || this.#restoring) await (this.#switching ?? this.#restoring);
    if (this.#phase.type !== "ready") return;
    if (!this.#modes.verified) throw new Error(acpTexts.modeUnavailable(this.#hooks.name));
    if (this.#stopAsked) {
      this.#stopAsked = false;
      this.#mapping.endTurn({ outcome: "interrupted" });
      return;
    }
    this.#prompt(text);
  }

  /**
   * An agent may still write updates of a turn after its answer, and ACP does not say which turn an
   * update belongs to. What it wrote before it answers one more request is read first.
   */
  async #passUpdatesOfLastTurn(): Promise<boolean> {
    const link = this.#link;
    if (link === undefined) return false;
    this.#phase = { type: "between" };
    if (this.#answersBetween) {
      try {
        await link.request(gapMethod, {}, turnGapMs);
      } catch (error) {
        if (error instanceof RequestTimedOut) this.#answersBetween = false;
      }
    }
    await link.settled();
    if ((this.#phase as Phase).type !== "between") return false;
    this.#phase = { type: "ready" };
    return true;
  }

  compact(): void {}

  steer(): void {}

  answer(key: string, answer: PersonAnswer): void {
    this.#requests.answer(key, answer);
  }

  async setModel(): Promise<ModelSwitch> {
    return { outcome: "refused", text: acpTexts.modelSwitch(this.#hooks.name) };
  }

  interrupt(): void {
    this.#requests.end();
    const phase = this.#phase;
    if (
      phase.type === "opening" ||
      phase.type === "between" ||
      (phase.type === "ready" && (this.#switching || this.#restoring))
    ) {
      this.#stopAsked = true;
    } else if (phase.type === "prompting" && !phase.cancelSent) {
      this.#phase = { type: "prompting", cancelSent: true };
      this.#cancelling = this.#link?.notify("session/cancel", { sessionId: this.#sessionId });
    }
  }

  async setMode(mode: PermissionMode): Promise<ModeSwitch> {
    const failed = { outcome: "failed", text: acpTexts.didNotStart(this.#hooks.name) } as const;
    if (this.#phase.type === "idle") return this.#modes.remember(mode);
    if (this.#switching) return failed;
    try {
      this.#switching = this.#switch(mode);
      return await this.#switching;
    } catch {
      return failed;
    } finally {
      this.#switching = undefined;
    }
  }

  async #switch(mode: PermissionMode): Promise<ModeSwitch> {
    if (this.#phase.type === "opening") await this.#opening;
    if (this.#restoring) await this.#restoring;
    const result = await this.#select(mode);
    if (result.outcome !== "switched" && !this.#modes.verified && this.#opened) {
      await this.#restore();
    }
    return result;
  }

  async #select(mode: PermissionMode): Promise<ModeSwitch> {
    const link = this.#link;
    if (!link || !this.#sessionId || this.#ended())
      return { outcome: "failed", text: acpTexts.didNotStart(this.#hooks.name) };
    const result = await this.#modes.select(mode, link, this.#sessionId, requestMs);
    if (this.#ended()) return { outcome: "failed", text: acpTexts.didNotStart(this.#hooks.name) };
    if (this.#modes.verified) this.#requests.verified();
    return result;
  }

  #ended() {
    return (
      this.#exit !== undefined || this.#phase.type === "closed" || this.#phase.type === "exited"
    );
  }

  async #restore() {
    const mode = this.#modes.mode;
    const result = await this.#select(mode);
    if (result.outcome === "switched" || this.#ended()) return;
    if (result.outcome === "refused")
      this.#open.report({ type: "mode-refused", mode, text: result.text });
    this.#fail(result.text);
  }

  #fail(error: string) {
    if (this.#ended()) return;
    this.interrupt();
    this.#mapping.endTurn({ outcome: "failed", error });
    void this.close();
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    this.#deliberate = true;
    const link = this.#link;
    const sessionId = this.#sessionId;
    const sendClose =
      link !== undefined &&
      sessionId !== undefined &&
      this.#facts.close &&
      this.#exit === undefined &&
      this.#phase.type !== "exited";
    this.#phase = { type: "closed" };
    this.#requests.end();
    this.#modes.close();
    this.#mapping.close();
    if (!this.#exit && link) await Promise.all([link.repliesQueued(), this.#cancelling]);
    if (sendClose) {
      try {
        await link.request("session/close", { sessionId }, closeMs);
      } catch {}
    }
    link?.close();
    await this.#agent?.close();
    if (this.#exit === undefined) this.#reportExited();
    await this.#exited;
  }

  async #runOpen(): Promise<AcpFailure | undefined> {
    this.#phase = { type: "opening" };
    try {
      await this.#openProcess();
      if (this.#phase.type === "opening") this.#phase = { type: "ready" };
      return undefined;
    } catch (error) {
      if (this.#deliberate) return undefined;
      const failure =
        error instanceof AcpFailure
          ? error
          : new AcpFailure(acpTexts.didNotStart(this.#hooks.name));
      this.#open.log(`The open of session ${this.#open.sessionId} failed`);
      void this.close();
      return failure;
    }
  }

  async #openProcess(): Promise<void> {
    const { name } = this.#hooks;
    const link = this.#startProcess();
    try {
      await this.#agent?.started;
    } catch (error) {
      throw new AcpFailure(
        error instanceof Error
          ? cutString(error.message, maxErrorLength)
          : acpTexts.didNotStart(name),
      );
    }
    await this.#initialize();
    const { authMethod } = this.#hooks;
    if (authMethod !== undefined) {
      const answered = await this.#ask("authenticate", { methodId: authMethod }, requestMs);
      if ("error" in answered) throw this.#failureOf(answered.error);
    }
    const answer = await this.#startConversation(link);
    const mode = this.#modes.mode;
    const result = this.#modes.open(answer) ?? (await this.#select(mode));
    if (result.outcome !== "switched") {
      if (result.outcome === "refused")
        this.#open.report({ type: "mode-refused", mode, text: result.text });
      throw new AcpFailure(result.text);
    }
    this.#opened = true;
    await link.settled();
  }

  #startProcess(): AcpLink {
    const open = this.#open;
    const link = new AcpLink({
      write: (text, written) => {
        if (this.#outputEnded || this.#exit || !this.#agent) written();
        else this.#agent.write(text, written);
      },
      pauseOutput: () => this.#agent?.pauseOutput(),
      resumeOutput: () => this.#agent?.resumeOutput(),
      rawLog: (text) => open.rawLog(text),
      drop: (reason) => open.drop(reason),
      log: (line) => open.log(`${line} in session ${open.sessionId}`),
      clock: this.#clock,
      onUpdate: (params) => this.#update(params),
      onPermission: (params, id) => this.#permission(params, id),
      onQuestion: (params, id) => this.#question(params, id),
      onWithdraw: (id) => this.#requests.withdraw(id),
    });
    this.#link = link;
    try {
      this.#agent = spawnAgentProcess({
        command: this.#program.command,
        args: [...this.#program.args, ...this.#hooks.args, ...(this.#isolation()?.args ?? [])],
        env: open.env,
        folder: open.folder,
        sessionId: open.sessionId,
        log: open.log,
        rawLog: (text) => link.writeRaw(text),
        processes: open.processes,
        onOutput: (text) => link.push(text),
        onOutputEnd: () => {
          this.#outputEnded = true;
          this.#requests.end();
          this.#modes.close();
          void this.#agent?.close();
        },
        onExit: (exit) => this.#processEnded(exit),
      });
    } catch {
      throw new AcpFailure(acpTexts.didNotStart(this.#hooks.name));
    }
    return link;
  }

  async #initialize(): Promise<void> {
    const { name } = this.#hooks;
    const capabilities: ClientCapabilities = { ...clientCapabilities };
    if (this.#hooks.clientMeta)
      capabilities._meta = { ...capabilities._meta, ...this.#hooks.clientMeta };
    const answered = await this.#ask(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "whaleshark", title: "Whaleshark", version: serverApp.version },
        clientCapabilities: capabilities,
      },
      initializeMs,
      acpTexts.didNotStart(name),
    );
    if ("error" in answered) {
      throw new AcpFailure(this.#agentText(answered.error.message) ?? acpTexts.didNotStart(name));
    }
    const initialized = readInitialize(answered.result);
    if (initialized === undefined) throw new AcpFailure(acpTexts.unreadableAnswer(name));
    if (initialized.protocolVersion !== PROTOCOL_VERSION) {
      throw new AcpFailure(acpTexts.protocolVersion(name));
    }
    if (isObject(answered.result) && this.#hooks.clientAccepted?.(answered.result._meta) === false)
      throw new AcpFailure(acpTexts.modeUnavailable(name));
    this.#facts = initialized.facts;
  }

  #isolation() {
    const isolation = this.#hooks.untrusted;
    return this.#open.trusted || isolation === "refuse" ? undefined : isolation;
  }

  async #startConversation(link: AcpLink): Promise<unknown> {
    const { name } = this.#hooks;
    const { reference, folder, sessionId: id } = this.#open;
    const params = { cwd: folder, mcpServers: [], _meta: this.#isolation()?.settings };
    const method = this.#facts.resume
      ? "session/resume"
      : this.#facts.load
        ? "session/load"
        : undefined;
    if (method === undefined) {
      this.#open.log(`${this.#hooks.id} in session ${id} advertises neither resume nor load`);
      throw new AcpFailure(acpTexts.noResume(name));
    }
    if (reference === undefined) {
      const answered = await this.#ask("session/new", params, requestMs);
      if ("error" in answered) throw this.#failureOf(answered.error);
      const sessionId = readSessionId(answered.result);
      if (sessionId === undefined) throw new AcpFailure(acpTexts.unreadableAnswer(name));
      this.#sessionId = sessionId;
      this.#mapping.setSession(sessionId);
      this.#open.report({ type: "reference", reference: sessionId });
      return answered.result;
    }
    if (!readId(reference)) throw new AcpFailure(acpTexts.unreadableAnswer(name));
    this.#sessionId = reference;
    this.#mapping.setSession(reference);
    const replaying = method === "session/load";
    if (replaying) link.startReplay();
    let answered: Answered;
    try {
      answered = await this.#ask(method, { sessionId: reference, ...params }, requestMs);
    } finally {
      if (replaying) link.finishReplay();
    }
    if ("error" in answered) {
      if (answered.error.code === resourceNotFound) {
        this.#sessionId = undefined;
        this.#open.report({ type: "conversation-gone" });
        throw new AcpFailure(acpTexts.conversationGone(name));
      }
      throw this.#failureOf(answered.error);
    }
    return answered.result;
  }

  #update(params: unknown) {
    if (this.#ended() || !isObject(params)) return;
    const { sessionId, update } = params;
    if (sessionId && sessionId === this.#sessionId && isObject(update)) {
      if (
        update.sessionUpdate === "current_mode_update" ||
        update.sessionUpdate === "config_option_update"
      ) {
        if (this.#modes.update(update) && this.#opened && !this.#restoring) {
          const text = acpTexts.modeChanged(this.#hooks.name);
          this.#open.log(`${text} in session ${this.#open.sessionId}`);
          if (this.#phase.type === "prompting") this.#mapping.notice(text);
          this.#restoring = this.#restore().finally(() => {
            this.#restoring = undefined;
          });
        }
        return;
      }
      if (
        update.sessionUpdate === "subagent_update" &&
        this.#phase.type === "prompting" &&
        !this.#phase.cancelSent
      )
        this.#requests.child(update.sessionId);
    }
    if (this.#phase.type !== "opening")
      this.#mapping.update(
        params,
        typeof sessionId === "string" && this.#requests.hasChild(sessionId),
      );
  }

  #prompt(text: string): void {
    const link = this.#link;
    const sessionId = this.#sessionId;
    if (link === undefined || sessionId === undefined) return;
    this.#phase = { type: "prompting", cancelSent: false };
    this.#prompted = true;
    link
      .request("session/prompt", { sessionId, prompt: [{ type: "text", text }] })
      .then(
        (result) =>
          this.#promptAnswered({ stopReason: isRecord(result) ? result.stopReason : undefined }),
        (error: unknown) => this.#promptFailed(error),
      )
      .catch((error: unknown) => {
        this.#open.log(
          `Cannot end the turn of ${this.#hooks.id} in session ${this.#open.sessionId}: ${error instanceof Error ? error.name : "an error"}`,
        );
      });
  }

  #promptFailed(error: unknown): void {
    if (error instanceof RequestError) {
      this.#promptAnswered({ error: { code: error.code, message: error.message } });
    } else if (error instanceof TooManyRequests && this.#phase.type === "prompting") {
      this.#phase = { type: "ready" };
      this.#open.report({
        type: "turn-ended",
        outcome: "failed",
        error: acpTexts.didNotAnswer(this.#hooks.name),
      });
    }
  }

  #promptAnswered(answer: Parameters<typeof promptAnswerEnd>[1]): void {
    if (this.#phase.type !== "prompting") return;
    this.#requests.end();
    if (this.#restoring) {
      this.#phase = { type: "prompting", cancelSent: true };
      void this.#restoring.then(() => this.#promptAnswered(answer));
      return;
    }
    this.#phase = { type: "ready" };
    this.#mapping.endTurn(
      promptAnswerEnd(this.#hooks.name, answer, (line) =>
        this.#open.log(`${line} in session ${this.#open.sessionId}`),
      ),
    );
  }

  #scope(session: unknown, request: unknown) {
    if (this.#ended() || this.#stopAsked || this.#outputEnded) return;
    const method = this.#link?.outstanding(request);
    if (this.#phase.type === "opening") {
      if (
        method === "session/new" ||
        method === "session/resume" ||
        method === "session/load" ||
        method === "initialize" ||
        method === "authenticate"
      ) {
        if (session === undefined || this.#sessionId === undefined || this.#sessionId === session)
          return "opening";
      }
      if (
        request === undefined &&
        this.#sessionId &&
        session === this.#sessionId &&
        this.#facts.resume
      )
        return "opening";
      return;
    }
    if (this.#phase.type !== "prompting" || this.#phase.cancelSent) return;
    if (request !== undefined) {
      if (method !== "session/prompt") return;
      if (session === undefined) return "turn";
    }
    if (session === this.#sessionId) return "turn";
    if (typeof session === "string" && this.#requests.hasChild(session)) return "child";
  }

  #permission(
    params: unknown,
    id: RpcId,
  ): RequestPermissionResponse | Promise<RequestPermissionResponse> {
    const cancel = { outcome: { outcome: "cancelled" } } as const;
    if (!isObject(params) || !readId(params.sessionId)) return cancel;
    const request =
      params.requestId ?? (isObject(params._meta) ? params._meta.requestId : undefined);
    const scope = this.#scope(params.sessionId, request);
    if (!scope || (scope !== "opening" && !this.#modes.verified)) return cancel;
    return this.#requests.permission(
      id,
      params,
      scope === "child",
      scope === "opening",
      this.#modes.canAdvance(scope === "child"),
    );
  }

  #question(
    params: unknown,
    id: RpcId,
  ): CreateElicitationResponse | Promise<CreateElicitationResponse> {
    const cancel = { action: "cancel" } as const;
    if (
      !isObject(params) ||
      (params.sessionId !== undefined) === (params.requestId !== undefined) ||
      (params.toolCallId != null &&
        (!toolId(params.toolCallId) || params.sessionId === undefined)) ||
      !this.#scope(params.sessionId, params.requestId)
    )
      return cancel;
    return this.#requests.question(id, params);
  }

  #processEnded(exit: ProcessExit): void {
    this.#exit = exit;
    this.#requests.end();
    this.#modes.close();
    if (this.#phase.type === "opening") {
      this.#link?.end();
      this.#phase = { type: "exited" };
      void this.#opening?.then(() => setImmediate(() => this.#reportExited()));
    } else if (this.#phase.type === "closed" || this.#link === undefined) {
      this.#link?.end();
      this.#reportExited();
    } else {
      this.#link.end(() => this.#reportExited());
    }
  }

  #reportExited(): void {
    if (this.#exitReported) return;
    this.#exitReported = true;
    if (this.#phase.type !== "closed") this.#phase = { type: "exited" };
    this.#mapping.close();
    this.#open.report({
      type: "exited",
      code: this.#exit?.code ?? null,
      signal: this.#exit?.signal ?? null,
    });
    this.#resolveExited();
  }

  async #ask(
    method: string,
    params: unknown,
    limitMs: number,
    timedOutText = acpTexts.didNotAnswer(this.#hooks.name),
  ): Promise<Answered> {
    const { name } = this.#hooks;
    const link = this.#link;
    if (link === undefined) throw new AcpFailure(acpTexts.didNotStart(name));
    try {
      return { result: await link.request(method, params, limitMs) };
    } catch (error) {
      if (error instanceof RequestError) {
        return { error: { code: error.code, message: error.message } };
      }
      if (error instanceof RequestTimedOut || error instanceof TooManyRequests) {
        this.#open.log(
          `${this.#hooks.id} did not take ${method} in session ${this.#open.sessionId}`,
        );
        throw new AcpFailure(timedOutText);
      }
      throw new AcpFailure(acpTexts.didNotStart(name));
    }
  }

  #failureOf(error: { code: number; message: string }): AcpFailure {
    if (error.code === authenticationRequired) {
      return new AcpFailure(acpTexts.signedOutTurn(this.#hooks.name));
    }
    return new AcpFailure(this.#agentText(error.message) ?? acpTexts.didNotStart(this.#hooks.name));
  }

  #agentText(message: string): string | undefined {
    return /\S/u.test(message) ? cutString(message, maxErrorLength) : undefined;
  }
}
