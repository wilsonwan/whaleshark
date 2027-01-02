import { codexCli } from "./cli-servers.ts";
import { CodexRequests, threadIdPattern } from "./codex-requests.ts";
import { readSkills as diskSkills } from "./skills/read.ts";
import { codexSkills, foldersOfProject } from "./skills/folders.ts";
import {
  type Answer,
  permissionModes,
  maxAgentTextLength,
  type PermissionMode,
} from "@whaleshark/protocol";
import {
  accessMismatch,
  threadAccess,
  turnAccess,
  isModeError,
  modeError,
  type Access,
} from "./codex-modes.ts";
import { onlyToolsConfig, onlyToolsProblem } from "./codex-only-tools.ts";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type {
  AdapterAttachment,
  AdapterEvent,
  AdapterOpenOptions,
  AdapterSession,
  AgentAdapter,
  ModeSwitch,
  ModelSwitch,
  SubagentStop,
} from "./adapter.ts";
import { letsThrough, prepareCopy, OnlyToolsError } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { findAgentProgram } from "./agent-program.ts";
import type { Programs } from "./program.ts";
import {
  checkFolder,
  startAgentProcess,
  type AgentProcess,
  type ProcessExit,
} from "./agent-process.ts";
import {
  compareVersions,
  formatVersion,
  minimumVersions,
  readProgramVersion,
  readExitCode,
} from "./agent-versions.ts";
import { CodexBackground } from "./codex-background.ts";
import {
  codexInput,
  readSkills,
  sessionInstructions,
  skillWords,
  UnavailableSkillError,
} from "./codex-input.ts";
import {
  configuredModels,
  initialise,
  readConfig,
  listCodexModels,
  readModels,
  requestTimeoutMs,
  type CodexModel,
} from "./codex-models.ts";
import { CodexTools, toolsUnavailable } from "./codex-tools.ts";
import { unchanged } from "./session-approval.ts";
import { planAccount } from "./usage/identity.ts";
import { codexAccount, CodexLimits } from "./codex-limits.ts";
import { codexWriter } from "./codex-title.ts";
import { CodexSteers } from "./codex-steers.ts";
import { CodexSuggestions } from "./codex-suggestions.ts";
import { CodexMapping } from "./codex-mapping.ts";
import { codexAuthor } from "./codex-marks.ts";
import {
  CodexAnswerError,
  CodexEndedError,
  CodexRpc,
  countCodexDrop,
  isFields,
  type Fields,
} from "./codex-rpc.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import { UntrustedError } from "./untrusted.ts";

export interface CodexProgram {
  command: string;
  /** Arguments that come before the adapter's own. */
  args: readonly string[];
}

export interface CodexOptions {
  /** Called before every start and every check. */
  locate: (env: AgentEnvironment, system?: Programs) => CodexProgram | undefined;
  clock?: SessionClock;
}

export const codexId = "codex";
const notOfferedText = "Codex does not offer this model or reasoning level";

class OnlyToolsProblem extends Error {}

/** The list that Codex gave when it started lacks the model. */
class UnlistedModelError extends CodexAnswerError {}

export const notInstalledText =
  "Codex is not installed on this connection. Install it, then send the message again.";
export const unreadableVersionText =
  "Whaleshark could not read the version of Codex, so it did not start it. Check that Codex runs, then send the message again.";
export const untrustedText =
  "Codex cannot run in a folder that is not trusted yet. Trust the folder, then send the message again.";
export const notStartedText =
  "Codex's app server did not start. Check that Codex runs, then send the message again.";
export const unansweredText =
  "Codex did not answer, so Whaleshark ended it. Send the message again to start it again.";
export const unreadableAnswerText =
  "Codex gave an answer Whaleshark could not read, so Whaleshark ended it.";

export const missingMessage =
  "Codex is not installed on this connection. Install it, then check again.";
export const unreadableVersionMessage =
  "Whaleshark could not read the version of Codex. Check that Codex runs, then check again.";
export const signedOutMessage = "You are not signed in to Codex.";
export const unreadableStatusMessage =
  "Whaleshark could not tell whether you are signed in to Codex. Check that `codex login status` runs, then check again.";

export function outdatedMessage(found: string, minimum: string): string {
  return `Codex ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Codex, then check again.`;
}

export function tooOldText(found: string, minimum: string): string {
  return `Codex ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Codex, then send the message again.`;
}

export { initializeTimeoutMs, requestTimeoutMs } from "./codex-models.ts";
export const checkTimeoutMs = 9_000;

/** Codex 0.177.1 answers `thread/resume` with this text and the id when it has no such thread. */
const threadGoneText = "no rollout found for thread id";

const cannotSwitch =
  "Codex cannot change permissions during a turn. Stop it or wait for it to finish, then switch again.";
const unconfirmed = "Codex did not confirm the change of permissions.";

const maxTurnIdLength = 256;

export function installedCodex(env: AgentEnvironment, system?: Programs): CodexProgram | undefined {
  return findAgentProgram("codex", env, system);
}

function homeFolder(env: AgentEnvironment): string {
  return env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();
}

export function codexAdapter(options: CodexOptions): AgentAdapter {
  const clock = options.clock ?? systemSessionClock;
  return {
    id: codexId,
    name: codexAuthor,
    setup: {
      install: {
        command: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        docs: "https://developers.openai.com/codex/cli/",
        update: ["update"],
        env: { CODEX_NON_INTERACTIVE: "1" },
        windows: {
          command: "irm https://chatgpt.com/codex/install.ps1 | iex",
          env: { CODEX_NON_INTERACTIVE: "1" },
        },
      },
      signIn: { program: options.locate, args: ["login", "--device-auth"] },
    },
    agentDesktops: true,
    tools: "http",
    copies: true,
    copiesStartCold: true,
    onlyTools: true,
    capabilities: {
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: false,
      relayedServers: true,
      steer: true,
      images: true,
      files: true,
      audio: false,
      commands: true,
    },
    modelAudio: true,
    skills: codexSkills,
    ...codexAccount(options.locate, clock),
    ...codexWriter(options.locate, clock),
    async cli(check, reference) {
      const program = options.locate(check.env);
      return program ? codexCli(program, check, clock, reference) : [];
    },
    async listModels(check) {
      const program = options.locate(check.env);
      if (!program) throw new Error(notInstalledText);
      return listCodexModels(program, check, clock);
    },
    permissionModes: permissionModes.map((mode) => ({ mode, enforcedBy: "agent" })),
    async open(open) {
      if (!open.trusted) {
        open.report({ type: "commands", commands: [] });
        throw new UntrustedError(untrustedText);
      }
      const program = options.locate(open.env);
      if (program === undefined) throw new Error(notInstalledText);
      checkFolder(open.folder);
      const version = await readProgramVersion({
        command: program.command,
        args: program.args,
        env: open.env,
        cwd: open.folder,
        signal: open.openingSignal,
        clock,
      });
      open.openingSignal?.throwIfAborted();
      if (version === undefined) throw new Error(unreadableVersionText);
      if (compareVersions(version, minimumVersions.codex) < 0) {
        throw new Error(tooOldText(formatVersion(version), formatVersion(minimumVersions.codex)));
      }
      open.log(
        `Starting Codex ${formatVersion(version)} at ${program.command} for session ${open.sessionId}`,
      );
      open.tools?.listToolsOnce?.();
      const session = await CodexSession.start(open, program, clock);
      if (open.onlyTools)
        await prepareCopy(
          open.openingSignal,
          () => session.close(),
          () => session.prepare(),
        );
      return session;
    },
    async check({ env, signal, system }) {
      const program = options.locate(env, system);
      if (program === undefined) {
        return { state: "missing", version: null, message: missingMessage };
      }
      const run = { system, command: program.command, env, cwd: homeFolder(env), clock, signal };
      const deadline = clock.now() + checkTimeoutMs;
      const version = await readProgramVersion({
        ...run,
        args: program.args,
        timeoutMs: checkTimeoutMs,
      });
      if (version === undefined) {
        return { state: "unknown", version: null, message: unreadableVersionMessage };
      }
      const found = formatVersion(version);
      if (compareVersions(version, minimumVersions.codex) < 0) {
        const minimum = formatVersion(minimumVersions.codex);
        return { state: "outdated", version: found, message: outdatedMessage(found, minimum) };
      }
      const code = await readExitCode({
        ...run,
        args: [...program.args, "login", "status"],
        timeoutMs: Math.max(0, deadline - clock.now()),
      });
      if (code === undefined) {
        return { state: "unknown", version: found, message: unreadableStatusMessage };
      }
      return code === 0
        ? { state: "ready", version: found }
        : { state: "signed-out", version: found, message: signedOutMessage };
    },
  };
}

type Choice = Pick<AdapterOpenOptions, "model" | "thinkingLevel">;

const backgroundStopMs = 3000;

interface Turn {
  context?: string;
  steers?: CodexSteers;
  model?: CodexModel;
  starting?: Promise<void>;
  onStarted?: () => void;
  compact?: { timer?: unknown; candidate?: string };
  id: string | undefined;
  interrupt: "none" | "asked" | "sent";
  untaken?: true;
}

class CodexSession implements AdapterSession {
  #open: Omit<AdapterOpenOptions, "tools">;
  #tools?: CodexTools;
  readonly #onlyTools: readonly string[];
  #notices: string[] = [];
  #outputEnded = false;
  #rpc: CodexRpc;
  #mapping: CodexMapping;
  #limits: CodexLimits;
  #accountKey?: string;
  #accountGeneration = 0;
  #requests: CodexRequests;
  #agent: AgentProcess | undefined;
  #thread: string | undefined;
  #initialized = false;
  #clock: SessionClock;
  #choice: Choice;
  #mode: PermissionMode;
  #switching?: { mode: PermissionMode; confirm: () => void; mismatch?: string };
  #opening = new Map<string, string>();
  #lookingUp?: Access;
  #models: CodexModel[] = [];
  #defaultModel: string | undefined;
  #paths = new Map<string, string>();
  #knownSkills: Set<string>;
  #reading: Promise<void> | undefined;
  #again = false;
  #liveSwitch = true;
  #previous = new Set<string>();
  #turn: Turn | undefined;
  #failure: string | undefined;
  #over = false;
  stoppingBackground: Promise<void> | undefined;
  #suggestions: CodexSuggestions | undefined;
  #background: CodexBackground;

  static async start(
    open: AdapterOpenOptions,
    program: CodexProgram,
    clock: SessionClock,
  ): Promise<CodexSession> {
    const session = new CodexSession(open, clock);
    session.#agent = await startAgentProcess({
      command: program.command,
      args: [...program.args, "app-server", "--listen", "stdio://"],
      env: open.env,
      folder: open.folder,
      sessionId: open.sessionId,
      log: open.log,
      rawLog: (line) => {
        if (session.#tools?.output) session.#tools.output.stderr(line, session.#open.rawLog);
        else session.#open.rawLog(line);
      },
      processes: open.processes,
      clock,
      onOutput: (text) => session.#rpc.push(text),
      onOutputEnd: () => {
        session.#outputEnded = true;
        session.#tools?.end();
        session.#rpc.end();
        session.#mapping.subagents.close();
        session.#requests.withdrawAll();
        void session.#agent?.close();
      },
      onExit: (exit) => session.#exited(exit),
    });
    return session;
  }

  private constructor({ tools, ...open }: AdapterOpenOptions, clock: SessionClock) {
    this.#knownSkills = new Set(open.knownSkills);
    this.#onlyTools = tools?.preAllowed ?? [];
    if (tools) {
      this.#tools = new CodexTools(tools, (text) => {
        this.#open.log(text);
        if (this.#turn) this.#notice(text);
        else this.#notices.push(text);
      });
    }
    this.#mode = open.mode;
    this.#clock = clock;
    this.#choice = { model: open.model, thinkingLevel: open.thinkingLevel };
    const drop = (reason: string) => {
      if (this.#over) return;
      countCodexDrop("unreadable", reason);
      open.drop(reason);
    };
    this.#open = { ...open, drop };
    this.#requests = new CodexRequests({
      clean: open.clean,
      report: (event) => this.#report(event),
      send: (id, result) => this.#rpc.reply(id, result),
      fail: (text) => this.#giveUp(text),
      log: open.log,
      asksPerson: (tool) => letsThrough(this.#mode) && !!tools?.asksPerson?.includes(tool),
      mayRemember: () => !this.#open.onlyTools && letsThrough(this.#mode),
      offerFolder: open.offerFolder,
      accountKey: () => (this.#switching ? undefined : this.#accountKey),
      readAccount: async () => {
        const generation = this.#accountGeneration;
        const account = await this.#rpc
          .request("account/rateLimits/read", {}, 2500)
          .catch(() => null);
        if (generation !== this.#accountGeneration) return;
        const id = isFields(account) ? account.accountId : undefined;
        this.#accountKey =
          typeof id === "string" && id.trim() === id && unchanged(id, open.clean)
            ? planAccount(undefined, id).account?.key
            : undefined;
        return this.#accountKey;
      },
    });
    this.#limits = new CodexLimits(clock, {
      clean: open.clean,
      latestLimits: open.latestLimits,
      report: (event) => this.#report(event),
    });
    this.#mapping = new CodexMapping(
      {
        clean: open.clean,
        mcpApp: tools?.mcpApp,
        requests: this.#requests,
        clock,
        scrubChild: (text) => this.#tools?.output?.childText(text) ?? text,
        overflow: () => this.#giveUp("Codex sent too many events before it confirmed the turn."),
        report: (event) => {
          if (this.#failure !== undefined) return;
          const turn = this.#turn;
          if (event.type === "turn-ended" && turn?.steers) return turn.steers.end(event);
          this.#report(event);
        },
        sandboxFailure: (text) => {
          if (this.#mode === "full-access") return;
          const bounded = open.clean.line(text, maxAgentTextLength);
          this.#report({ type: "mode-refused", mode: this.#mode, text: bounded });
          return bounded;
        },
        reviews: () => this.#mode === "auto",
        receipt: (id) => this.#turn?.steers?.receipt(id),
        rerouted: (model) => {
          if (this.#turn) this.#turn.model = this.#find(model);
        },
        drop,
      },
      open,
    );
    this.#rpc = new CodexRpc({
      clean: open.clean,
      write: (text, beforeWrite) => this.#agent?.write(text, undefined, beforeWrite),
      unreadBytes: () => this.#agent?.stdin.writableLength ?? 0,
      onRequest: (id, method, params) =>
        !!this.#failure || this.#over || this.#mapping.request(id, method, params),
      onOverflow: () => this.#giveUp("Codex sent a message larger than 16 MiB."),
      onInvalidRequest: () => this.#giveUp("Codex sent a request without a usable identifier."),
      onNotification: (method, params) => this.#notification(method, params),
      drop,
      rawLog: open.rawLog,
      mainThread: () => this.#thread,
      scrub: this.#tools && ((line) => this.#tools?.output?.scrub(line) ?? line),
      clock,
    });
    this.#background = new CodexBackground({
      clean: open.clean,
      clock,
      report: (works) => this.#report({ type: "background", works }),
      protectFiles: (running) => this.#report({ type: "background-files", running }),
      request: (method, params) => this.#request(method, params),
    });
    if (open.promptSuggestions)
      this.#suggestions = new CodexSuggestions(this.#rpc, {
        report: (text) => this.#report({ type: "prompt-suggestion", text }),
        log: open.log,
      });
  }

  get #access(): Access {
    return this.#open.onlyTools ? "reading" : this.#mode;
  }

  async prepare(): Promise<void> {
    let problem: string | undefined;
    try {
      await this.#openThread();
      problem = this.#failure ?? (this.#thread ? undefined : "Codex did not open the conversation");
    } catch (error) {
      problem = error instanceof OnlyToolsProblem ? error.message : this.#failureOf(error);
    }
    if (problem === undefined) return;
    await this.close();
    throw new OnlyToolsError(codexAuthor, this.#open.clean.cut(problem, maxAgentTextLength));
  }

  stopBackground(key: string): Promise<SubagentStop> {
    return this.#background.stop(key);
  }

  async #endBackground(): Promise<void> {
    if (await this.#background.stopAll(backgroundStopMs)) return;
    this.#giveUp("Codex did not end what ran in the background, so Whaleshark closed it.");
    await this.#agent?.close();
  }

  stopSuggestions(): void {
    this.#suggestions?.stop();
  }

  startTurn(text: string, attachments: readonly AdapterAttachment[], messageStart = 0): void {
    const turn: Turn = {
      context: text.slice(0, messageStart),
      id: undefined,
      interrupt: "none",
    };
    turn.steers = new CodexSteers({
      validateSkills: (text) => this.#validateSkills(text),
      input: ({ text, attachments, context }) =>
        codexInput(text, attachments, this.#paths, turn.model, context),
      send: (expectedTurnId, clientUserMessageId, input, beforeWrite) =>
        this.#rpc.request(
          "turn/steer",
          { threadId: this.#thread, expectedTurnId, clientUserMessageId, input },
          requestTimeoutMs,
          undefined,
          beforeWrite,
        ),
      pending: (key, pending) => this.#report({ type: "message-pending", key, pending }),
      taken: (key) => this.#report({ type: "message-taken", key }),
      end: (event) => this.#report({ type: "turn-ended", ...event }),
      failed: () =>
        this.#giveUp(
          "Codex did not confirm which steered messages it took, so Whaleshark closed it.",
        ),
      refused: (key, error) => {
        if (error instanceof UnavailableSkillError)
          this.#report({ type: "message-refused", key, text: error.message });
        else this.#open.log("Codex could not take a steered message");
      },
    });
    this.#start(turn, text.slice(messageStart), attachments);
  }

  whenTurnStarts(started: () => void): void {
    const turn = this.#turn;
    if (!turn) return;
    if (turn.id !== undefined) started();
    else turn.onStarted = started;
  }

  steer(
    key: string,
    text: string,
    attachments: readonly AdapterAttachment[],
    messageStart = 0,
  ): void {
    this.#turn?.steers?.add(
      key,
      text.slice(messageStart),
      attachments,
      text.slice(0, messageStart),
    );
  }

  compact(): void {
    this.#start({ id: undefined, interrupt: "none", compact: {} }, "", []);
  }

  #notice(text: string) {
    this.#report({ type: "item-added", key: randomUUID(), content: { kind: "notice", text } });
  }

  #start(turn: Turn, text: string, attachments: readonly AdapterAttachment[]): void {
    this.#suggestions?.turnStarting();
    this.#turn = turn;
    for (const text of this.#notices.splice(0)) this.#notice(text);
    turn.starting = this.#run(turn, text, attachments).catch((error: unknown) => {
      if (this.#turn !== turn) return;
      if (!this.#failure && turn.id === undefined && error instanceof CodexEndedError)
        turn.untaken = true;
      this.#giveUp(this.#failureOf(error));
    });
  }

  answer(key: string, answer: Answer): void {
    this.#requests.answer(key, answer);
  }

  interrupt(): void {
    const turn = this.#turn;
    if (turn === undefined || turn.interrupt !== "none") return;
    this.#requests.end();
    turn.interrupt = "asked";
    turn.steers?.stop();
    if (this.#tools?.pending) {
      this.#tools.end();
      this.#rpc.end();
      void this.#agent?.close();
      return;
    }
    this.#sendInterrupt(turn);
  }

  async setMode(mode: PermissionMode): Promise<ModeSwitch> {
    if (this.#open.onlyTools) return { outcome: "switched" };
    const failed = { outcome: "failed", text: unconfirmed } as const;
    if (this.#over || this.#failure || this.#switching) return failed;
    if (mode === this.#mode) return { outcome: "switched" };
    if (this.#turn) return { outcome: "failed", text: cannotSwitch };
    if (this.#lookingUp) return failed;
    if (!this.#thread) {
      this.#requests.clearApprovals();
      this.#mode = mode;
      return { outcome: "switched" };
    }
    let confirm!: () => void;
    const confirmed = new Promise<void>((resolve) => {
      confirm = resolve;
    });
    this.#switching = { mode, confirm };
    const timer = this.#clock.setTimeout(() => this.#giveUp(unconfirmed), requestTimeoutMs);
    try {
      const result = await this.#request("thread/settings/update", {
        threadId: this.#thread,
        ...turnAccess(mode),
      });
      if (!isFields(result)) throw new Error(unconfirmed);
      await confirmed;
      if (this.#over || this.#failure) return failed;
      if (this.#switching.mismatch) {
        const text = this.#switching.mismatch;
        this.#giveUp(text);
        return { outcome: "refused", text };
      }
      this.#requests.clearApprovals();
      this.#mode = mode;
      return { outcome: "switched" };
    } catch (error) {
      const refusal = modeError(error, this.#open.clean);
      const available = !this.#over && !this.#failure;
      this.#giveUp(unconfirmed);
      return refusal && available ? { outcome: "refused", text: refusal } : failed;
    } finally {
      this.#clock.clearTimeout(timer);
      this.#switching = undefined;
    }
  }

  #settings(params: unknown): void {
    if (
      !isFields(params) ||
      typeof params.threadId !== "string" ||
      !threadIdPattern.test(params.threadId)
    )
      return;
    const settings = isFields(params.threadSettings) ? params.threadSettings : {};
    const change = this.#switching;
    if (params.threadId !== this.#thread) {
      if (!this.#lookingUp && (this.#thread || !this.#turn)) return;
      const text = accessMismatch(
        this.#lookingUp ?? this.#access,
        settings,
        settings.sandboxPolicy,
        this.#open.clean,
      );
      if (text) {
        if (this.#opening.size >= 64) return this.#giveUp(unconfirmed);
        this.#opening.set(structuredClone(params.threadId), text);
      }
      return;
    }
    const text = accessMismatch(
      change?.mode ?? this.#access,
      settings,
      settings.sandboxPolicy,
      this.#open.clean,
    );
    if (change) {
      if (
        settings.approvalPolicy == null ||
        settings.approvalsReviewer == null ||
        !isFields(settings.sandboxPolicy)
      )
        return this.#giveUp(unconfirmed);
      change.mismatch ??= text;
      change.confirm();
    } else if (text) this.#refused(text);
  }

  #refused(text: string): void {
    if (this.#failure || this.#over) return;
    this.#report({ type: "mode-refused", mode: this.#mode, text });
    this.interrupt();
    this.#giveUp(text);
  }

  #find(model: string): CodexModel | undefined {
    return this.#models.find((entry) => entry.listed.id === model);
  }

  #selection(choice: Choice) {
    const model = choice.model ?? this.#defaultModel;
    const entry = model && this.#find(model);
    if (!entry && choice.model !== null) throw new UnlistedModelError(notOfferedText);
    if (
      !entry ||
      (choice.thinkingLevel !== null &&
        !entry.listed.thinkingLevels.some((level) => level.id === choice.thinkingLevel))
    ) {
      throw new CodexAnswerError(notOfferedText);
    }
    const effort = choice.thinkingLevel ?? entry.effort;
    if (effort === null)
      throw new CodexAnswerError("Codex did not give a default reasoning level for this model");
    return { model: entry.listed.id, effort };
  }

  async setModel(model: string | null, thinkingLevel: string | null): Promise<ModelSwitch> {
    const failed = { outcome: "failed", text: "Codex ended before it switched its model" } as const;
    if (this.#over || this.#failure) return failed;
    const choice = { model, thinkingLevel };
    const turn = this.#turn;
    let updating = false;
    try {
      if (turn?.steers && !turn.id) await turn.starting;
      if (this.#over || this.#failure) return failed;
      if (this.#thread) {
        if (model === null) await this.#resolveDefault();
        const pair = this.#selection(choice);
        if (
          this.#liveSwitch &&
          turn?.id &&
          turn === this.#turn &&
          turn.steers &&
          turn.interrupt === "none"
        ) {
          updating = true;
          const result = await this.#rpc.request(
            "turn/settings/update",
            {
              threadId: this.#thread,
              turnId: turn.id,
              ...pair,
            },
            requestTimeoutMs,
            (answer) => {
              if (isFields(answer) && answer.status === "applied" && turn === this.#turn) {
                turn.model = this.#find(pair.model);
                this.#mapping.setModel(pair.model);
              }
            },
          );
          if (
            !isFields(result) ||
            (result.status !== "applied" && result.status !== "targetUnavailable")
          ) {
            this.#giveUp(unreadableAnswerText);
            return { outcome: "failed", text: unreadableAnswerText };
          }
        }
      }
    } catch (error) {
      if (!(error instanceof CodexAnswerError)) {
        this.#giveUp(this.#failureOf(error));
        return failed;
      }
      if (
        !updating ||
        (error.code !== -32601 &&
          error.message !== "turn settings updates require the step_model_switching feature")
      ) {
        return {
          outcome: "refused",
          text: error.message,
          ...(error instanceof UnlistedModelError && { unlisted: true as const }),
        };
      }
      this.#liveSwitch = false;
    }
    if (this.#over || this.#failure) return failed;
    this.#choice = choice;
    return { outcome: "switched" };
  }

  #clearTurn(): void {
    const turn = this.#turn;
    this.#requests.end();
    this.#turn = undefined;
    if (turn?.interrupt === "sent") this.#rpc.interrupted();
    if (turn?.id) {
      this.#previous.add(turn.id);
      if (this.#previous.size > 1000) this.#previous.delete(this.#previous.values().next().value!);
    }
    if (turn?.compact?.timer !== undefined) this.#clock.clearTimeout(turn.compact.timer);
    turn?.steers?.stop();
  }

  async close(): Promise<void> {
    this.#suggestions?.stop();
    this.#mapping.subagents.close();
    this.#limits.close();
    this.#over = true;
    this.#background.close();
    this.#switching?.confirm();
    this.#clearTurn();
    this.#tools?.end();
    this.#rpc.end();
    await this.#agent?.close();
  }

  async #run(turn: Turn, text: string, attachments: readonly AdapterAttachment[]): Promise<void> {
    if (this.#switching || this.#failure) return this.#giveUp(unconfirmed);
    if (!this.#thread) await this.#openThread();
    if (this.#failure || this.#outputEnded) return;
    if (this.#turn !== turn || this.#thread === undefined) return;
    if (turn.interrupt !== "none") {
      return this.#report({ type: "turn-ended", outcome: "interrupted" });
    }
    this.#mapping.turnStarting(turn.compact !== undefined);
    let result: unknown;
    try {
      if (turn.compact) {
        turn.compact.timer = this.#clock.setTimeout(
          () => this.#giveUp(unansweredText),
          requestTimeoutMs,
        );
        await this.#request("thread/compact/start", { threadId: this.#thread });
        if (this.#turn === turn) this.#mapping.compactAcknowledged();
        return;
      }
      const pair = this.#selection(this.#choice);
      turn.model = this.#find(pair.model);
      this.#mapping.setModel(pair.model);
      let input: Fields[];
      try {
        await this.#validateSkills(text);
        input = await codexInput(text, attachments, this.#paths, turn.model, turn.context);
      } catch (error) {
        if (error instanceof UnavailableSkillError && this.#turn === turn) {
          this.#mapping.turnRefused(error.message);
          return this.#report({
            type: "turn-ended",
            outcome: "failed",
            error: error.message,
            unavailableSkill: true,
          });
        }
        throw new CodexAnswerError(
          error instanceof Error ? error.message : "The attachment could not be read",
        );
      }
      if (this.#turn !== turn || this.#failure || this.#outputEnded) return;
      if (turn.interrupt !== "none")
        return this.#report({ type: "turn-ended", outcome: "interrupted" });
      result = await this.#request("turn/start", {
        threadId: this.#thread,
        ...turnAccess(this.#access),
        clientUserMessageId: randomUUID(),
        input,
        ...pair,
      });
    } catch (error) {
      if (this.#turn !== turn || !(error instanceof CodexAnswerError)) throw error;
      const refusal = modeError(error, this.#open.clean);
      if (refusal) return this.#refused(refusal);
      this.#mapping.turnRefused(error.message);
      return this.#report({ type: "turn-ended", outcome: "failed", error: error.message });
    }
    if (this.#turn !== turn || this.#failure) return;
    const started =
      isFields(result) && isFields(result.turn) && result.turn.status === "inProgress"
        ? result.turn.id
        : undefined;
    if (typeof started !== "string" || started === "" || started.length > maxTurnIdLength) {
      return this.#giveUp(unreadableAnswerText);
    }
    this.#report({ type: "turn-accepted" });
    this.#started(turn, started);
  }

  #started(turn: Turn, id: string): void {
    turn.id = structuredClone(id);
    turn.onStarted?.();
    this.#mapping.turnStarted(turn.id);
    if (this.#turn !== turn) return;
    this.#sendInterrupt(turn);
    turn.steers?.start(turn.id);
  }

  #notification(method: string, params: unknown): void {
    if (this.#over || this.#failure) return;
    this.#background.notification(method, params, this.#turn === undefined);
    if (method === "account/updated") {
      this.#accountGeneration++;
      this.#accountKey = undefined;
    }
    if (method === "account/rateLimits/updated") return this.#limits.update(params);
    if (method === "mcpServer/startupStatus/updated") return this.#tools?.notification(params);
    if (method === "thread/settings/updated") return this.#settings(params);
    if (method === "skills/changed" && (this.#thread || this.#reading)) {
      void this.#skills();
      return;
    }
    const turn = this.#turn;
    if (turn?.compact?.timer !== undefined) {
      if (!isFields(params)) return;
      if (this.#mapping.holdRequestNotification(method, params)) return;
      if (params.threadId !== this.#thread) return;
      const compact = turn.compact;
      if (
        method === "turn/started" &&
        isFields(params.turn) &&
        params.turn.status === "inProgress"
      ) {
        const id = params.turn.id;
        if (
          typeof id === "string" &&
          id !== "" &&
          id.length <= maxTurnIdLength &&
          !this.#previous.has(id)
        ) {
          compact.candidate = structuredClone(id);
          this.#sendInterrupt(turn);
        }
        return;
      }
      const candidate = compact.candidate;
      if (!candidate) return;
      if (
        (method === "thread/tokenUsage/updated" ||
          method === "error" ||
          method === "model/rerouted") &&
        params.turnId === candidate
      ) {
        this.#mapping.holdTurnUpdate(method, params);
        return;
      }
      const item = params.item;
      const begins =
        (method === "item/started" || method === "item/completed") &&
        params.turnId === candidate &&
        isFields(item) &&
        item.type === "contextCompaction" &&
        typeof item.id === "string" &&
        item.id !== "" &&
        item.id.length <= maxTurnIdLength;
      const ends =
        method === "turn/completed" &&
        isFields(params.turn) &&
        params.turn.id === candidate &&
        (params.turn.status === "failed" || params.turn.status === "interrupted");
      if (!begins && !ends) return;
      this.#clock.clearTimeout(compact.timer);
      compact.timer = undefined;
      this.#started(turn, candidate);
    }
    this.#mapping.notification(method, params);
  }

  async #validateSkills(text: string): Promise<void> {
    if (this.#reading && /(?:^|\s)\/\S/u.test(text)) await this.#reading;
    const missing = new Set<string>();
    for (const match of text.matchAll(skillWords)) {
      const name = match[1]!;
      if (!this.#paths.has(name)) missing.add(name);
    }
    if (!missing.size) return;
    let unavailable = [...missing].find((name) => this.#knownSkills.has(name));
    if (!unavailable) {
      const { folder, env } = this.#open;
      const folders = codexSkills.folders(homeFolder(env), env, await foldersOfProject(folder));
      const skills = await diskSkills(folders, codexSkills);
      unavailable = skills.find(({ name }) => missing.has(name))?.name;
    }
    if (unavailable)
      throw new UnavailableSkillError(`The skill /${unavailable} is unavailable in Codex.`);
  }

  #skills(): Promise<void> {
    if (this.#reading) {
      this.#again = true;
      return this.#reading;
    }
    this.#reading = this.#readSkills().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  async #readSkills(): Promise<void> {
    const deadline = this.#clock.now() + requestTimeoutMs;
    do {
      this.#again = false;
      try {
        const answer = await this.#rpc.request(
          "skills/list",
          { cwds: [this.#open.folder] },
          deadline - this.#clock.now(),
        );
        const { commands, paths, disabled } = readSkills(
          answer,
          this.#open.folder,
          this.#open.clean,
          this.#open.drop,
        );
        if (!this.#again) {
          this.#paths = paths;
          for (const name of paths.keys()) this.#knownSkills.add(name);
          for (const name of disabled) this.#knownSkills.add(name);
          this.#report({ type: "commands", commands });
          return;
        }
      } catch {
        if (!this.#over) this.#open.log("Whaleshark could not read the skills of Codex");
      }
    } while (this.#again && !this.#over && !this.#failure && this.#clock.now() < deadline);
    if (!this.#over && this.#knownSkills.size) {
      this.#paths.clear();
      this.#report({ type: "commands", commands: [] });
    }
  }

  async #resolveDefault(): Promise<string> {
    if (this.#defaultModel) return this.#defaultModel;
    this.#lookingUp = this.#access;
    try {
      return await this.#readDefault();
    } finally {
      this.#lookingUp = undefined;
      if (this.#thread) this.#opening.clear();
    }
  }

  async #readDefault(): Promise<string> {
    const mode = this.#access;
    let result: unknown;
    try {
      result = await this.#request("thread/start", { ...threadAccess(mode), ephemeral: true });
    } catch (error) {
      const refusal = modeError(error, this.#open.clean);
      if (refusal) this.#refused(refusal);
      throw error;
    }
    const id = threadIdOf(result);
    if (!isFields(result) || !id || id === this.#thread || id === this.#source)
      throw new Error(unreadableAnswerText);
    this.#mapping.subagents.exclude(id);
    await this.#request("thread/unsubscribe", { threadId: id });
    const model = typeof result.model === "string" ? this.#find(result.model) : undefined;
    const mismatch =
      accessMismatch(mode, result, result.sandbox, this.#open.clean) ?? this.#opening.get(id);
    if (mismatch) {
      this.#refused(mismatch);
      throw new Error(mismatch);
    }
    if (!model) throw new CodexAnswerError("Codex did not give a usable default model");
    this.#defaultModel = model.listed.id;
    return this.#defaultModel;
  }

  get #source(): string | undefined {
    return this.#open.reference ?? this.#open.copyOf?.reference;
  }

  async #openThread(): Promise<void> {
    const agent = await initialise(this.#rpc, true);
    if (this.#suggestions) this.#suggestions.agent = agent;
    this.#initialized = true;
    const { reference } = this.#open;
    const source = this.#source;
    const upTo = reference === undefined ? this.#open.copyOf?.upTo : undefined;
    const models = await readModels(
      (params) => this.#request("model/list", params),
      this.#open.clean,
    );
    const config = await readConfig(this.#rpc, this.#open.folder);
    this.#models = configuredModels(models, config);
    const developerInstructions = sessionInstructions(config);
    const model =
      this.#choice.model ?? (source === undefined ? undefined : await this.#resolveDefault());
    const access = threadAccess(this.#access);
    const request = (config: Fields) => {
      const serviceTier = this.#open.fast && model ? this.#find(model)?.fastTier : undefined;
      if (this.#open.fast && !serviceTier)
        throw new CodexAnswerError("Fast mode is unavailable for this model");
      const settings = {
        ...access,
        developerInstructions,
        ...(model && { model }),
        ...(serviceTier && { serviceTier }),
        config,
      };
      return source === undefined
        ? this.#request("thread/start", settings)
        : this.#request(reference === undefined ? "thread/fork" : "thread/resume", {
            threadId: source,
            ...settings,
            ...(upTo && "after" in upTo && { lastTurnId: upTo.after }),
            excludeTurns: true,
          });
    };
    let result: unknown;
    try {
      const given = this.#tools?.config(config);
      const tools = this.#open.onlyTools ? onlyToolsConfig(config, given) : given;
      if (this.#open.onlyTools && !tools)
        throw new OnlyToolsProblem("Codex did not list its MCP servers");
      if (this.#over || this.#outputEnded || this.#failure) return;
      if (this.#open.onlyTools ? this.#turn : this.#turn?.interrupt !== "none")
        return this.#report({ type: "turn-ended", outcome: "interrupted" });
      try {
        result = await request({ ...access.config, ...tools });
      } catch (error) {
        if (!tools || this.#open.onlyTools || !toolsRefused(error)) throw error;
        this.#tools?.fail();
        try {
          result = await request(access.config);
        } catch (retryError) {
          if (toolsRefused(retryError)) throw new CodexAnswerError(toolsUnavailable);
          throw retryError;
        }
      }
    } catch (error) {
      const refusal = modeError(error, this.#open.clean);
      if (refusal) this.#refused(refusal);
      if (source === undefined || !isThreadGone(error)) throw error;
      this.#report({ type: "conversation-gone" });
      this.#clearTurn();
      return undefined;
    }
    const thread = threadIdOf(result);
    if (
      !isFields(result) ||
      thread === undefined ||
      (reference === undefined ? thread === source : thread !== reference)
    ) {
      this.#giveUp(unreadableAnswerText);
      return undefined;
    }
    const otherAccess =
      accessMismatch(this.#access, result, result.sandbox, this.#open.clean) ??
      this.#opening.get(thread);
    this.#opening.clear();
    if (otherAccess !== undefined) {
      this.#refused(otherAccess);
      return undefined;
    }
    this.#thread = thread;
    const openedModel = result.model;
    if (model === undefined && typeof openedModel === "string")
      this.#defaultModel = this.#find(openedModel)?.listed.id;
    this.#mapping.threadOpened(thread, openedModel);
    this.#report({ type: "reference", reference: thread });
    await this.#tools?.check(thread, this.#rpc, this.#clock);
    if (this.#open.onlyTools) {
      const problem = await onlyToolsProblem(
        (method, params) => this.#request(method, params),
        thread,
        this.#onlyTools,
        agent,
      );
      if (problem) throw new OnlyToolsProblem(problem);
    }
    if (!this.#over && !this.#outputEnded && !this.#failure) await this.#skills();
  }

  #request(method: string, params: Fields): Promise<unknown> {
    return this.#rpc.request(method, params, requestTimeoutMs);
  }

  #sendInterrupt(turn: Turn): void {
    const turnId = turn.id ?? turn.compact?.candidate;
    if (
      this.#turn !== turn ||
      turn.interrupt !== "asked" ||
      turnId === undefined ||
      this.#thread === undefined
    )
      return;
    turn.interrupt = "sent";
    this.#request("turn/interrupt", { threadId: this.#thread, turnId }).catch((error: unknown) => {
      if (this.#turn === turn) this.#giveUp(this.#failureOf(error));
    });
  }

  #failureOf(error: unknown): string {
    if (error instanceof CodexAnswerError) return error.message;
    return this.#initialized ? unansweredText : notStartedText;
  }

  #giveUp(text: string): void {
    if (this.#over || this.#failure !== undefined) return;
    this.#mapping.turnRefused(text);
    this.#mapping.subagents.close();
    this.#failure = text;
    this.#switching?.confirm();
    this.#turn?.steers?.stop();
    void this.#agent?.close();
  }

  #exited(exit: ProcessExit): void {
    this.#requests.clearApprovals();
    this.#requests.end();
    this.#rpc.end();
    if (!this.#failure)
      this.#mapping.turnRefused(this.#turn?.interrupt === "none" ? "Compaction failed" : undefined);
    const failure = this.#failure ?? (this.#initialized ? undefined : notStartedText);
    if (this.#turn !== undefined && failure !== undefined) {
      const { untaken } = this.#turn;
      this.#report({
        type: "turn-ended",
        outcome: "failed",
        error: failure,
        ...(untaken && { untaken }),
      });
    }
    this.#report({ type: "exited", ...exit });
    this.#tools?.end();
    this.#tools?.output?.end(this.#open.rawLog, this.#open.report);
    this.#mapping.subagents.close();
    this.#limits.close();
    this.#over = true;
    this.#background.close();
    this.#switching?.confirm();
    this.#clearTurn();
  }

  #report(event: AdapterEvent): void {
    if (this.#over) return;
    const ended = event.type === "turn-ended" ? this.#turn : undefined;
    const stopped = ended !== undefined && ended.interrupt !== "none";
    if (event.type === "turn-ended") {
      const id = this.#turn?.id;
      if (id !== undefined) this.#open.report({ type: "point", point: { after: id } });
      if (this.#turn?.interrupt !== "none" || event.outcome === "interrupted")
        this.#mapping.subagents.close();
      if (event.outcome === "failed" && event.limit?.resetsAt === null) {
        event = { ...event, limit: { resetsAt: this.#limits.pendingReset() } };
      }
      this.#clearTurn();
    }
    if (stopped)
      this.stoppingBackground = this.#endBackground().finally(() => {
        this.stoppingBackground = undefined;
      });
    if (ended || (event.type === "item-changed" && event.content.kind === "subagent"))
      this.#background.setChildren(this.#mapping.subagents.background);
    if (ended && !stopped) void this.#background.turnEnded();
    if (this.#tools?.output) this.#tools.output.report(event, this.#open.report);
    else this.#open.report(event);
    if (ended && !ended.compact && this.#thread && event.type === "turn-ended")
      this.#suggestions?.turnEnded(this.#thread, ended.id, event.outcome === "done");
  }
}

function toolsRefused(error: unknown) {
  return (
    error instanceof CodexAnswerError &&
    (error.code === -32600 || error.code === -32602) &&
    !isModeError(error) &&
    !isThreadGone(error) &&
    /\b(?:mcp[_ ]?servers?|http_headers|tool_timeout_sec|startup_timeout_sec|approval_mode)\b/iu.test(
      error.message,
    ) &&
    /\b(?:invalid|unsupported|unknown|unexpected|unrecognised|unrecognized|rejected|refused|disallowed|not (?:supported|allowed|permitted)|must be|cannot parse|failed to (?:parse|load) config)\b/iu.test(
      error.message,
    )
  );
}

function isThreadGone(error: unknown): boolean {
  return error instanceof CodexAnswerError && error.message.startsWith(threadGoneText);
}

function threadIdOf(result: unknown): string | undefined {
  const id = isFields(result) && isFields(result.thread) ? result.thread.id : undefined;
  return typeof id === "string" && threadIdPattern.test(id) ? id : undefined;
}
