import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  PROTOCOL_VERSION,
  RequestError,
  type ClientCapabilities,
  type RequestPermissionRequest,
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
import {
  chooseMode,
  readId,
  readInitialize,
  readSessionId,
  type AgentFacts,
  type ModeChoice,
  type ModeTarget,
} from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { AcpMapping, promptAnswerEnd } from "./acp-mapping.ts";
import { AcpLink, RequestTimedOut, TooManyRequests } from "./acp-stream.ts";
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
  readProgramVersion,
  runProgram,
  type Version,
} from "./agent-versions.ts";
import { serverApp } from "./app.ts";
import { cutString } from "./item-size.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export interface AcpProgram {
  command: string;
  /** Arguments that come before the hook set's own. */
  args: readonly string[];
}

export interface AcpOptions {
  /** Finds the program, each time a process is about to start and each time the agent is checked. */
  locate?: (env: AgentEnvironment) => AcpProgram | undefined;
  clock?: SessionClock;
  /** The minimum versions, by the hook sets' `minimumVersion` key. */
  versions?: Readonly<Record<string, Version>>;
}

/** What the client offers the agent at `initialize`: no file system, no terminal, no sign-in. */
export const clientCapabilities = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  auth: { terminal: false },
  session: { notices: {} },
} satisfies ClientCapabilities;

export const initializeMs = 10_000;
export const requestMs = 30_000;
export const closeMs = 2_000;
const maxErrorLength = 2000;

const authenticationRequired = -32000;
const resourceNotFound = -32002;

const homeOf = (env: AgentEnvironment): string =>
  env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();

/** The hook set's program in the folders of the environment's `PATH`, in `~/.local/bin`, then its own folders. */
export function locateProgram(hooks: AcpHooks, env: AgentEnvironment): AcpProgram | undefined {
  const command = findProgram(hooks.program.file, [
    ...pathFolders(env.PATH),
    join(homeOf(env), ".local", "bin"),
    ...(hooks.program.folders ?? []),
  ]);
  return command === undefined ? undefined : { command, args: [] };
}

/**
 * The adapter of every agent that speaks the Agent Client Protocol, with what is particular to one
 * agent in its hooks. Each adapter session is one process, started at the first turn, which serves
 * every turn of the session. The agent runs in full access, enforced by the app: each permission
 * request is answered with its allow-once option.
 */
export function acpAdapter(hooks: AcpHooks, options: AcpOptions = {}): AgentAdapter {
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
    name,
    permissionModes: [{ mode: "full-access", enforcedBy: "app" }],
    capabilities: {
      models: false,
      compact: false,
      contextUsage: false,
      steer: false,
      commands: false,
      images: false,
      files: false,
    },
    listModels: async () => [],
    async open(open) {
      const program = locate(open.env);
      if (program === undefined) throw new Error(acpTexts.notInstalled(name));
      if (!open.trusted) throw new Error(acpTexts.untrusted(name));
      checkFolder(open.folder);
      const version = await readVersion({
        command: program.command,
        args: program.args,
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
      const output = await runProgram({ ...run, args: [...program.args, ...signedIn.args] });
      const code = output?.code;
      if (code !== undefined && code !== null && signedIn.signedIn.includes(code)) {
        return { state: "ready", version: found };
      }
      if (code !== undefined && code !== null && signedIn.signedOut.includes(code)) {
        return { state: "signed-out", version: found, message: acpTexts.signedOut(name) };
      }
      const message = acpTexts.unknownSignIn(name, hooks.program.file, signedIn);
      return { state: "unknown", version: found, message };
    },
  };
}

/** A failure that ends the open, or the turn, with a text for people. */
class AcpFailure extends Error {}

type Phase =
  | { type: "idle" }
  | { type: "opening" }
  | { type: "ready" }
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
  #facts: AgentFacts = { resume: false, load: false, close: false };
  #modeChoice: ModeChoice | undefined;
  #opening: Promise<AcpFailure | undefined> | undefined;
  #stopAsked = false;
  #deliberate = false;
  #closing: Promise<void> | undefined;
  #exit: ProcessExit | undefined;
  #exitReported = false;
  #exited: Promise<void>;
  #resolveExited: () => void = () => {};

  constructor(open: AdapterOpenOptions, program: AcpProgram, hooks: AcpHooks, clock: SessionClock) {
    this.#open = open;
    this.#program = program;
    this.#hooks = hooks;
    this.#clock = clock;
    this.#exited = new Promise((resolve) => (this.#resolveExited = resolve));
    this.#mapping = new AcpMapping(hooks, {
      report: (event) => open.report(event),
      drop: (reason) => open.drop(reason),
      log: (line) => open.log(`${line} in session ${open.sessionId}`),
    });
  }

  async startTurn(text: string): Promise<void> {
    if (this.#phase.type === "idle") this.#opening = this.#runOpen();
    const failure = await this.#opening;
    if (failure !== undefined) throw new Error(failure.message);
    const { type } = this.#phase;
    if (type === "closed") return;
    if (type !== "ready") throw new Error(acpTexts.didNotStart(this.#hooks.name));
    if (this.#stopAsked) {
      this.#stopAsked = false;
      this.#open.report({ type: "turn-ended", outcome: "interrupted" });
      return;
    }
    this.#prompt(text);
  }

  compact(): void {}

  steer(): void {}

  answer(_key: string, _answer: PersonAnswer): void {}

  async setModel(): Promise<ModelSwitch> {
    return { outcome: "refused", text: acpTexts.modelSwitch(this.#hooks.name) };
  }

  interrupt(): void {
    const phase = this.#phase;
    if (phase.type === "opening") {
      this.#stopAsked = true;
    } else if (phase.type === "prompting" && !phase.cancelSent) {
      this.#phase = { type: "prompting", cancelSent: true };
      this.#link?.notify("session/cancel", { sessionId: this.#sessionId });
    }
  }

  async setMode(mode: PermissionMode): Promise<ModeSwitch> {
    const name = this.#hooks.name;
    if (mode !== "full-access") return { outcome: "failed", text: acpTexts.onlyFullAccess(name) };
    if (this.#phase.type === "opening") await this.#opening;
    const { type } = this.#phase;
    if (type === "closed" || type === "exited") {
      return { outcome: "failed", text: acpTexts.didNotStart(name) };
    }
    if (type === "idle" || this.#hooks.fullAccessBase === undefined) return { outcome: "switched" };
    if (this.#modeChoice === undefined) return { outcome: "switched" };
    try {
      const refusal = await this.#selectMode(this.#modeChoice.target);
      return refusal === undefined
        ? { outcome: "switched" }
        : { outcome: "refused", text: refusal };
    } catch (error) {
      return {
        outcome: "failed",
        text: error instanceof Error ? error.message : acpTexts.didNotAnswer(name),
      };
    }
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
    if (sendClose) {
      try {
        await link.request("session/close", { sessionId }, closeMs);
      } catch {
        // The process is ended next, whatever the agent answered.
      }
    }
    this.#mapping.close();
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
    await this.#chooseMode(answer);
  }

  #startProcess(): AcpLink {
    const open = this.#open;
    const link = new AcpLink({
      write: (text) => this.#agent?.write(text),
      rawLog: (text) => open.rawLog(text),
      drop: (reason) => open.drop(reason),
      log: (line) => open.log(`${line} in session ${open.sessionId}`),
      clock: this.#clock,
      onUpdate: (params) => this.#mapping.update(params),
      onPermission: (params) => this.#permission(params),
    });
    this.#link = link;
    try {
      this.#agent = spawnAgentProcess({
        command: this.#program.command,
        args: [...this.#program.args, ...this.#hooks.args],
        env: open.env,
        folder: open.folder,
        sessionId: open.sessionId,
        log: open.log,
        rawLog: (text) => link.writeRaw(text),
        processes: open.processes,
        onOutput: (text) => link.push(text),
        onExit: (exit) => this.#processEnded(exit),
      });
    } catch {
      throw new AcpFailure(acpTexts.didNotStart(this.#hooks.name));
    }
    return link;
  }

  async #initialize(): Promise<void> {
    const { name } = this.#hooks;
    const answered = await this.#ask(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "whaleshark", title: "Whaleshark", version: serverApp.version },
        clientCapabilities,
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
    this.#facts = initialized.facts;
  }

  /** Starts or continues the agent's conversation, and gives the answer that holds its modes. */
  async #startConversation(link: AcpLink): Promise<unknown> {
    const { name } = this.#hooks;
    const { reference, folder, sessionId: id } = this.#open;
    if (reference === undefined) {
      const answered = await this.#ask("session/new", { cwd: folder, mcpServers: [] }, requestMs);
      if ("error" in answered) throw this.#failureOf(answered.error);
      const sessionId = readSessionId(answered.result);
      if (sessionId === undefined) throw new AcpFailure(acpTexts.unreadableAnswer(name));
      this.#sessionId = sessionId;
      this.#mapping.setSession(sessionId);
      this.#open.report({ type: "reference", reference: sessionId });
      return answered.result;
    }
    const method = this.#facts.resume
      ? "session/resume"
      : this.#facts.load
        ? "session/load"
        : undefined;
    if (method === undefined) {
      this.#open.log(`${this.#hooks.id} in session ${id} advertises neither resume nor load`);
      throw new AcpFailure(acpTexts.noResume(name));
    }
    this.#sessionId = reference;
    this.#mapping.setSession(reference);
    const replaying = method === "session/load";
    if (replaying) link.startReplay();
    let answered: Answered;
    try {
      answered = await this.#ask(
        method,
        { sessionId: reference, cwd: folder, mcpServers: [] },
        requestMs,
      );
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

  async #chooseMode(answer: unknown): Promise<void> {
    const base = this.#hooks.fullAccessBase;
    if (base === undefined) return;
    const choice = chooseMode(answer, base);
    this.#modeChoice = choice;
    if (choice === undefined) {
      this.#open.log(
        `${this.#hooks.id} in session ${this.#open.sessionId} does not offer the mode for full access`,
      );
      return;
    }
    if (choice.current) return;
    const refusal = await this.#selectMode(choice.target);
    if (refusal === undefined) return;
    this.#open.report({ type: "mode-refused", mode: "full-access", text: refusal });
    throw new AcpFailure(refusal);
  }

  /** The agent's text when it refuses the mode, or undefined once it is selected. */
  async #selectMode(target: ModeTarget): Promise<string | undefined> {
    const sessionId = this.#sessionId;
    const answered =
      target.type === "config"
        ? await this.#ask(
            "session/set_config_option",
            { sessionId, configId: target.configId, value: target.value },
            requestMs,
          )
        : await this.#ask("session/set_mode", { sessionId, modeId: target.modeId }, requestMs);
    if (!("error" in answered)) return undefined;
    return this.#agentText(answered.error.message) ?? acpTexts.unreadableAnswer(this.#hooks.name);
  }

  #prompt(text: string): void {
    const link = this.#link;
    const sessionId = this.#sessionId;
    if (link === undefined || sessionId === undefined) return;
    this.#phase = { type: "prompting", cancelSent: false };
    this.#mapping.beginTurn();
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
    this.#phase = { type: "ready" };
    this.#mapping.endTurn(
      promptAnswerEnd(this.#hooks.name, answer, (line) =>
        this.#open.log(`${line} in session ${this.#open.sessionId}`),
      ),
    );
  }

  #permission(params: RequestPermissionRequest): RequestPermissionResponse {
    const choose = (kind: string) =>
      params.options.find(
        (option) => option.kind === kind && readId(option.optionId) !== undefined,
      );
    const allow = choose("allow_once");
    if (allow !== undefined) return { outcome: { outcome: "selected", optionId: allow.optionId } };
    this.#open.log(
      `${this.#hooks.id} asked for a permission with no allow-once option in session ${this.#open.sessionId}`,
    );
    if (params.sessionId === this.#sessionId) {
      this.#mapping.notice(acpTexts.permissionNotGranted(this.#hooks.name));
    }
    const reject = choose("reject_once");
    return reject === undefined
      ? { outcome: { outcome: "cancelled" } }
      : { outcome: { outcome: "selected", optionId: reject.optionId } };
  }

  #processEnded(exit: ProcessExit): void {
    this.#exit = exit;
    this.#link?.end();
    if (this.#phase.type !== "closed" && this.#phase.type !== "idle")
      this.#phase = { type: "exited" };
    // The open's failure reaches the server first: it holds the agent's text.
    void (this.#opening ?? Promise.resolve()).then(() => setImmediate(() => this.#reportExited()));
  }

  #reportExited(): void {
    if (this.#exitReported) return;
    this.#exitReported = true;
    this.#open.report({
      type: "exited",
      code: this.#exit?.code ?? null,
      signal: this.#exit?.signal ?? null,
    });
    this.#resolveExited();
  }

  /** Sends a request, with its answer or the agent's error as the result. */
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
