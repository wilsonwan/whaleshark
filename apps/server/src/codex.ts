import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
  AdapterAttachment,
  AdapterEvent,
  AdapterOpenOptions,
  AdapterSession,
  AgentAdapter,
  ModeSwitch,
  ModelSwitch,
} from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { findProgram, pathFolders } from "./agent-program.ts";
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
import { codexInput, readSkills } from "./codex-input.ts";
import {
  initialise,
  listCodexModels,
  readModels,
  requestTimeoutMs,
  type CodexModel,
} from "./codex-models.ts";
import { CodexSteers } from "./codex-steers.ts";
import { codexAuthor, CodexMapping } from "./codex-mapping.ts";
import { CodexAnswerError, CodexRpc, isFields, type Fields } from "./codex-rpc.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export interface CodexProgram {
  command: string;
  /** Arguments that come before the adapter's own. */
  args: readonly string[];
}

export interface CodexOptions {
  /** Called before every start and every check. */
  locate: (env: AgentEnvironment) => CodexProgram | undefined;
  clock?: SessionClock;
}

export const codexId = "codex";

export const notInstalledText =
  "Codex is not installed on this machine. Install it, then send the message again.";
export const unreadableVersionText =
  "Whaleshark could not read the version of Codex, so it did not start it. Check that Codex runs, then send the message again.";
export const untrustedText =
  "Codex cannot run in a project that is not trusted yet. Trust the project, then send the message again.";
export const notStartedText =
  "Codex's app server did not start. Check that Codex runs, then send the message again.";
export const unansweredText =
  "Codex did not answer, so Whaleshark ended it. Send the message again to start it again.";
export const unreadableAnswerText =
  "Codex gave an answer Whaleshark could not read, so Whaleshark ended it.";

export const missingMessage =
  "Codex is not installed on this machine. Install it, then check again.";
export const unreadableVersionMessage =
  "Whaleshark could not read the version of Codex. Check that Codex runs, then check again.";
export const signedOutMessage =
  "You are not signed in to Codex. Sign in to Codex in a terminal, then check again.";
export const unreadableStatusMessage =
  "Whaleshark could not tell whether you are signed in to Codex. Check that `codex login status` runs, then check again.";

export function outdatedMessage(found: string, minimum: string): string {
  return `Codex ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Codex, then check again.`;
}

export function tooOldText(found: string, minimum: string): string {
  return `Codex ${found} is older than ${minimum}, the oldest version Whaleshark supports. Update Codex, then send the message again.`;
}

export { initializeTimeoutMs, requestTimeoutMs } from "./codex-models.ts";
/** Under the server's 10 seconds for a check, so that a slow one still names what it waited for. */
export const checkTimeoutMs = 9_000;

/** Codex 0.177.1 answers `thread/resume` with this text and the id when it has no such thread. */
const threadGoneText = "no rollout found for thread id";

const fullAccess = { approvalPolicy: "never", sandbox: "danger-full-access" } as const;

/** Codex's ids are UUIDs; the pattern leaves room for another form. */
const threadIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const maxTurnIdLength = 256;
const maxPolicyLength = 64;

export function installedCodex(env: AgentEnvironment): CodexProgram | undefined {
  const command = findProgram("codex", [
    ...pathFolders(env.PATH),
    join(homeFolder(env), ".local", "bin"),
  ]);
  return command === undefined ? undefined : { command, args: [] };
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
      },
      signIn: { program: options.locate, args: ["login", "--device-auth"] },
    },
    capabilities: {
      models: true,
      compact: true,
      contextUsage: true,
      limits: false,
      limitStop: false,
      spendReset: false,
      subagents: false,
      stopSubagent: false,
      relayedServers: false,
      steer: true,
      images: true,
      files: true,
      commands: true,
    },
    async listModels(check) {
      const program = options.locate(check.env);
      if (!program) throw new Error(notInstalledText);
      return listCodexModels(program, check, clock);
    },
    permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
    async open(open) {
      if (!open.trusted) {
        open.report({ type: "commands", commands: [] });
        throw new Error(untrustedText);
      }
      const program = options.locate(open.env);
      if (program === undefined) throw new Error(notInstalledText);
      checkFolder(open.folder);
      const version = await readProgramVersion({
        command: program.command,
        args: program.args,
        env: open.env,
        cwd: open.folder,
        clock,
      });
      if (version === undefined) throw new Error(unreadableVersionText);
      if (compareVersions(version, minimumVersions.codex) < 0) {
        throw new Error(tooOldText(formatVersion(version), formatVersion(minimumVersions.codex)));
      }
      open.log(
        `Starting Codex ${formatVersion(version)} at ${program.command} for session ${open.sessionId}`,
      );
      return CodexSession.start(open, program, clock);
    },
    async check({ env, signal }) {
      const program = options.locate(env);
      if (program === undefined) {
        return { state: "missing", version: null, message: missingMessage };
      }
      const run = { command: program.command, env, cwd: homeFolder(env), clock, signal };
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

interface Turn {
  steers?: CodexSteers;
  images?: boolean;
  starting?: Promise<void>;
  compact?: { timer?: unknown; candidate?: string };
  id: string | undefined;
  interrupt: "none" | "asked" | "sent";
}

class CodexSession implements AdapterSession {
  #open: AdapterOpenOptions;
  #rpc: CodexRpc;
  #mapping: CodexMapping;
  #agent: AgentProcess | undefined;
  #thread: string | undefined;
  #initialized = false;
  #clock: SessionClock;
  #choice: Choice;
  #models: CodexModel[] = [];
  #defaultModel: string | undefined;
  #paths = new Map<string, string>();
  #reading = false;
  #again = false;
  #liveSwitch = true;
  #previous = new Set<string>();
  #turn: Turn | undefined;
  #failure: string | undefined;
  #over = false;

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
      rawLog: open.rawLog,
      processes: open.processes,
      onOutput: (text) => session.#rpc.push(text),
      onExit: (exit) => session.#exited(exit),
    });
    return session;
  }

  private constructor(open: AdapterOpenOptions, clock: SessionClock) {
    this.#open = open;
    this.#clock = clock;
    this.#choice = { model: open.model, thinkingLevel: open.thinkingLevel };
    const drop = (reason: string) => {
      if (!this.#over) open.drop(reason);
    };
    this.#mapping = new CodexMapping({
      report: (event) => {
        if (this.#failure !== undefined) return;
        const turn = this.#turn;
        if (event.type === "turn-ended" && turn?.steers) return turn.steers.end(event);
        this.#report(event);
      },
      receipt: (id) => this.#turn?.steers?.receipt(id),
      rerouted: (model) => {
        if (this.#turn) this.#turn.images = this.#find(model)?.images;
      },
      drop,
    });
    this.#rpc = new CodexRpc({
      write: (text) => this.#agent?.write(text),
      unreadBytes: () => this.#agent?.stdin.writableLength ?? 0,
      onNotification: (method, params) => this.#notification(method, params),
      drop,
      rawLog: open.rawLog,
      clock,
    });
  }

  startTurn(text: string, attachments: readonly AdapterAttachment[]): void {
    const turn: Turn = {
      id: undefined,
      interrupt: "none",
    };
    turn.steers = new CodexSteers({
      input: (message) => codexInput(message.text, message.attachments, this.#paths, turn.images),
      send: (expectedTurnId, clientUserMessageId, input) =>
        this.#request("turn/steer", {
          threadId: this.#thread,
          expectedTurnId,
          clientUserMessageId,
          input,
        }),
      taken: (key) => this.#report({ type: "message-taken", key }),
      end: (event) => this.#report({ type: "turn-ended", ...event }),
      failed: () =>
        this.#giveUp(
          "Codex did not confirm which steered messages it took, so Whaleshark closed it.",
        ),
      log: () => this.#open.log("Codex could not take a steered message"),
    });
    this.#start(turn, text, attachments);
  }

  steer(key: string, text: string, attachments: readonly AdapterAttachment[]): void {
    this.#turn?.steers?.add(key, text, attachments);
  }

  compact(): void {
    this.#start({ id: undefined, interrupt: "none", compact: {} }, "", []);
  }

  #start(turn: Turn, text: string, attachments: readonly AdapterAttachment[]): void {
    this.#turn = turn;
    turn.starting = this.#run(turn, text, attachments).catch((error: unknown) => {
      if (this.#turn === turn) this.#giveUp(this.#failureOf(error));
    });
  }

  answer(): void {}

  interrupt(): void {
    const turn = this.#turn;
    if (turn === undefined || turn.interrupt !== "none") return;
    turn.interrupt = "asked";
    turn.steers?.stop();
    this.#sendInterrupt(turn);
  }

  async setMode(): Promise<ModeSwitch> {
    return this.#over || this.#failure !== undefined
      ? { outcome: "failed", text: "Codex ended before it switched its mode" }
      : { outcome: "switched" };
  }

  #find(model: string): CodexModel | undefined {
    return this.#models.find((entry) => entry.listed.id === model);
  }

  #selection(choice: Choice) {
    const model = choice.model ?? this.#defaultModel;
    const entry = model && this.#find(model);
    if (
      !entry ||
      (choice.thinkingLevel !== null &&
        !entry.listed.thinkingLevels.some((level) => level.id === choice.thinkingLevel))
    ) {
      throw new CodexAnswerError("Codex does not offer this model or reasoning level");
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
                turn.images = this.#find(pair.model)?.images;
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
        return { outcome: "refused", text: error.message };
      }
      this.#liveSwitch = false;
    }
    if (this.#over || this.#failure) return failed;
    this.#choice = choice;
    return { outcome: "switched" };
  }

  #clearTurn(): void {
    const turn = this.#turn;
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
    this.#over = true;
    this.#clearTurn();
    this.#rpc.end();
    await this.#agent?.close();
  }

  async #run(turn: Turn, text: string, attachments: readonly AdapterAttachment[]): Promise<void> {
    this.#thread ??= await this.#openThread();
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
      turn.images = this.#find(pair.model)?.images;
      this.#mapping.setModel(pair.model);
      let input: Fields[];
      try {
        input = await codexInput(text, attachments, this.#paths, turn.images);
      } catch (error) {
        throw new CodexAnswerError(
          error instanceof Error ? error.message : "The attachment could not be read",
        );
      }
      if (this.#turn !== turn) return;
      if (turn.interrupt !== "none")
        return this.#report({ type: "turn-ended", outcome: "interrupted" });
      result = await this.#request("turn/start", {
        threadId: this.#thread,
        clientUserMessageId: randomUUID(),
        input,
        ...pair,
      });
    } catch (error) {
      if (this.#turn !== turn || !(error instanceof CodexAnswerError)) throw error;
      this.#mapping.turnRefused(error.message);
      return this.#report({ type: "turn-ended", outcome: "failed", error: error.message });
    }
    if (this.#turn !== turn) return;
    const started = isFields(result) && isFields(result.turn) ? result.turn.id : undefined;
    if (typeof started !== "string" || started === "" || started.length > maxTurnIdLength) {
      return this.#giveUp(unreadableAnswerText);
    }
    this.#started(turn, started);
  }

  #started(turn: Turn, id: string): void {
    turn.id = structuredClone(id);
    this.#mapping.turnStarted(turn.id);
    if (this.#turn !== turn) return;
    this.#sendInterrupt(turn);
    turn.steers?.start(turn.id);
  }

  #notification(method: string, params: unknown): void {
    if (this.#over || this.#failure) return;
    if (method === "skills/changed" && (this.#thread || this.#reading)) {
      void this.#skills();
      return;
    }
    const turn = this.#turn;
    if (turn?.compact?.timer !== undefined) {
      if (!isFields(params) || params.threadId !== this.#thread) return;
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
      if (method === "thread/tokenUsage/updated" && params.turnId === candidate) {
        this.#mapping.holdUsage(params);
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

  async #skills(): Promise<void> {
    if (this.#reading) {
      this.#again = true;
      return;
    }
    this.#reading = true;
    const deadline = this.#clock.now() + requestTimeoutMs;
    do {
      this.#again = false;
      try {
        const answer = await this.#rpc.request(
          "skills/list",
          { cwds: [this.#open.folder] },
          deadline - this.#clock.now(),
        );
        const { commands, paths } = readSkills(answer, this.#open.folder, this.#open.drop);
        if (!this.#again) {
          this.#paths = paths;
          this.#report({ type: "commands", commands });
        }
      } catch {
        if (!this.#over) this.#open.log("Whaleshark could not read the skills of Codex");
      }
    } while (this.#again && !this.#over && !this.#failure && this.#clock.now() < deadline);
    this.#reading = false;
  }

  async #resolveDefault(): Promise<string> {
    if (this.#defaultModel) return this.#defaultModel;
    const result = await this.#request("thread/start", { ...fullAccess, ephemeral: true });
    const id = threadIdOf(result);
    if (!isFields(result) || !id || id === this.#thread || id === this.#open.reference)
      throw new Error(unreadableAnswerText);
    await this.#request("thread/unsubscribe", { threadId: id });
    const model = typeof result.model === "string" ? this.#find(result.model) : undefined;
    if (!model || accessMismatch(result))
      throw new CodexAnswerError("Codex did not give a usable default model");
    this.#defaultModel = model.listed.id;
    return this.#defaultModel;
  }

  async #openThread(): Promise<string | undefined> {
    await initialise(this.#rpc, true);
    this.#initialized = true;
    const { reference } = this.#open;
    this.#models = await readModels((params) => this.#request("model/list", params));
    const model =
      this.#choice.model ?? (reference === undefined ? undefined : await this.#resolveDefault());
    const settings = { ...fullAccess, ...(model && { model }) };
    let result: unknown;
    try {
      result =
        reference === undefined
          ? await this.#request("thread/start", settings)
          : await this.#request("thread/resume", {
              threadId: reference,
              ...settings,
              excludeTurns: true,
            });
    } catch (error) {
      if (reference === undefined || !isThreadGone(error)) throw error;
      this.#report({ type: "conversation-gone" });
      this.#clearTurn();
      return undefined;
    }
    const thread = threadIdOf(result);
    if (thread === undefined || (reference !== undefined && thread !== reference)) {
      this.#giveUp(unreadableAnswerText);
      return undefined;
    }
    const otherAccess = accessMismatch(result as Fields);
    if (otherAccess !== undefined) {
      this.#report({ type: "mode-refused", mode: "full-access", text: otherAccess });
      this.#giveUp(otherAccess);
      return undefined;
    }
    const openedModel = (result as Fields).model;
    if (model === undefined && typeof openedModel === "string")
      this.#defaultModel = this.#find(openedModel)?.listed.id;
    this.#mapping.threadOpened(thread, openedModel);
    this.#report({ type: "reference", reference: thread });
    await this.#skills();
    return thread;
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
    if (this.#turn?.interrupt === "none") this.#mapping.turnRefused(text);
    this.#failure = text;
    void this.#agent?.close();
  }

  #exited(exit: ProcessExit): void {
    this.#rpc.end();
    if (this.#turn?.interrupt === "none" && !this.#failure)
      this.#mapping.turnRefused("Compaction failed");
    const failure = this.#failure ?? (this.#initialized ? undefined : notStartedText);
    if (this.#turn !== undefined && failure !== undefined) {
      this.#report({ type: "turn-ended", outcome: "failed", error: failure });
    }
    this.#report({ type: "exited", ...exit });
    this.#over = true;
    this.#clearTurn();
  }

  #report(event: AdapterEvent): void {
    if (this.#over) return;
    if (event.type === "turn-ended") this.#clearTurn();
    this.#open.report(event);
  }
}

function isThreadGone(error: unknown): boolean {
  return error instanceof CodexAnswerError && error.message.startsWith(threadGoneText);
}

function threadIdOf(result: unknown): string | undefined {
  const id = isFields(result) && isFields(result.thread) ? result.thread.id : undefined;
  return typeof id === "string" && threadIdPattern.test(id) ? id : undefined;
}

function accessMismatch(thread: Fields): string | undefined {
  const policy = thread.approvalPolicy;
  const sandbox = isFields(thread.sandbox) ? thread.sandbox.type : undefined;
  if (policy === fullAccess.approvalPolicy && sandbox === "dangerFullAccess") return undefined;
  return `Codex would not run in full access, but with the approval policy ${named(policy)} and the sandbox ${named(sandbox)}, so Whaleshark sent it nothing.`;
}

function named(value: unknown): string {
  if (isFields(value)) return named(Object.keys(value)[0]);
  return typeof value === "string" && value.length <= maxPolicyLength ? `"${value}"` : "unknown";
}
