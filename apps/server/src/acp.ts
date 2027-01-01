import {
  confirmedMode,
  invalidChoice,
  selections,
  legacyMode,
  type Options as OfferedOptions,
} from "./acp-offers.ts";
import type { AcpSelection } from "@whaleshark/protocol";
import { conversationHeld } from "./failure-words.ts";
import { cliProgram } from "./cli-processes.ts";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import {
  PROTOCOL_VERSION,
  RequestError,
  type ClientCapabilities,
  type CreateElicitationResponse,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import type { ClientCapabilities as UnstableClientCapabilities } from "@agentclientprotocol/sdk/unstable";
import type { Answer as PersonAnswer, PermissionMode } from "@whaleshark/protocol";
import type {
  AdapterAttachment,
  AdapterOpenOptions,
  AdapterSession,
  AgentAdapter,
  CheckOptions,
  ModeSwitch,
  ModelSwitch,
  RestartContext,
} from "./adapter.ts";
import { noFacts, readId, readInitialize, readSessionId, type AgentFacts } from "./acp-answers.ts";
import { acpLimits, headlessCommand, quotaStop } from "./acp-limits.ts";
import type { AcpHooks, AcpSignIn } from "./acp-hooks.ts";
import { acpInput, acpCommands, checkedHooks } from "./acp-input.ts";
import { badCommandReason } from "./agent-commands.ts";
import { AcpTools } from "./acp-tools.ts";
import { titleOperation } from "./acp-title.ts";
import { AcpSteering } from "./acp-steering.ts";
import { AcpModels } from "./acp-models.ts";
import {
  acpCli,
  inspectModelLevels,
  isolatedAcp,
  listAcpModels,
  sessionlessFailure,
} from "./acp-listing.ts";
import { AcpOpening, advertised, authentication, launchSession } from "./acp-opening.ts";
import { AcpModes, currentMode, offeredModes } from "./acp-modes.ts";
import { AcpRequests } from "./acp-requests.ts";
import { isObject, type Fields } from "./acp-updates.ts";
import { AcpMapping, promptAnswerEnd, toolId } from "./acp-mapping.ts";
import {
  PromptTooLarge,
  AcpLink,
  RequestTimedOut,
  TooManyRequests,
  type RpcId,
} from "./acp-stream.ts";
import { acpTexts } from "./acp-texts.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import {
  checkFolder,
  spawnAgentProcess,
  type AgentProcess,
  type ProcessExit,
} from "./agent-process.ts";
import { findAgentProgram } from "./agent-program.ts";
import type { Programs } from "./program.ts";
import {
  compareVersions,
  formatVersion,
  minimumVersions,
  readExitCode,
  readProgramVersion,
  type Version,
} from "./agent-versions.ts";
import { ProgramRefusal, programs } from "./program.ts";
import { serverApp } from "./app.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import { UntrustedError } from "./untrusted.ts";

export interface AcpProgram {
  command: string;
  args: readonly string[];
}

export interface AcpOptions {
  system?: Programs;
  /** Called each time a process is about to start and each time the agent is checked. */
  locate?: (env: AgentEnvironment, system?: Programs) => AcpProgram | undefined;
  clock?: SessionClock;
  versions?: Readonly<Record<string, Version>>;
}

export const clientCapabilities = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  elicitation: { form: {} },
  auth: { terminal: false },
  session: { notices: {}, compaction: {} },
} satisfies ClientCapabilities;

export const initializeMs = 10_000;
export const requestMs = 30_000;
export const closeMs = 2_000;
export const turnGapMs = 1_000;
export const signInCheckMs = 6_000;
const maxErrorLength = 2000;

/** ACP keeps method names that begin with an underscore for extensions, so an agent refuses it. */
const gapMethod = "_whaleshark/turn";

const authenticationRequired = -32000;
const resourceNotFound = -32002;

const homeOf = (env: AgentEnvironment): string =>
  env.HOME !== undefined && isAbsolute(env.HOME) ? env.HOME : homedir();

export function locateProgram(
  hooks: AcpHooks,
  env: AgentEnvironment,
  system?: Programs,
): AcpProgram | undefined {
  return findAgentProgram(hooks.program.file, env, system, hooks.program.folders);
}

function needsOpeningProof(hooks: AcpHooks) {
  return !!hooks.opening || !!hooks.permissionOption;
}

export function acpAdapter(hooks: AcpHooks, options: AcpOptions = {}): AgentAdapter {
  hooks = checkedHooks(hooks);
  const option = hooks.permissionOption;
  if (
    option &&
    (!readId(option.id) || offeredModes(hooks).some(({ mode }) => !readId(option.values?.[mode])))
  )
    throw new Error("Invalid ACP permission option");
  if (hooks.clientMeta !== undefined) {
    const encoded = JSON.stringify(hooks.clientMeta);
    const clientMeta: unknown =
      encoded && Buffer.byteLength(encoded) <= 4096 ? JSON.parse(encoded) : undefined;
    if (!isRecord(hooks.clientMeta) || !isRecord(clientMeta))
      throw new Error("ACP client metadata must be a JSON object of at most 4 KiB");
    hooks = { ...hooks, clientMeta };
  }
  const system = options.system ?? programs;
  const clock = options.clock ?? systemSessionClock;
  const versions = options.versions ?? minimumVersions;
  if (!Object.hasOwn(versions, hooks.minimumVersion)) {
    throw new Error(`The minimum versions have no entry ${hooks.minimumVersion}`);
  }
  const minimum = (versions as Readonly<Record<string, Version>>)[hooks.minimumVersion] as Version;
  const locate =
    options.locate ??
    ((env: AgentEnvironment, system?: Programs) => locateProgram(hooks, env, system));
  const { name } = hooks;
  const heard: Heard = { audio: false };
  const learn = (result: unknown) => {
    const facts = validateInitialize(hooks, result);
    heard.audio = facts.prompt.audio;
    return facts;
  };
  const readVersion = hooks.readVersion ?? readProgramVersion;
  async function versionOf(
    program: AcpProgram,
    env: AgentEnvironment,
    folder: string,
    signal?: AbortSignal,
    extra: readonly string[] = [],
  ) {
    const version = await readVersion({
      command: program.command,
      args: [...program.args, ...extra],
      env,
      cwd: folder,
      system,
      clock,
      signal,
    });
    if (version === undefined) throw new Error(acpTexts.unreadableVersion(name));
    if (compareVersions(version, minimum) < 0) {
      throw new Error(acpTexts.tooOld(name, formatVersion(version), formatVersion(minimum)));
    }
    return version;
  }
  async function auxiliary({ env, signal }: CheckOptions, folder: string) {
    const program = locate(env, system);
    if (!program) throw new Error(acpTexts.notInstalled(name));
    await versionOf(program, env, folder, signal);
    return program;
  }
  async function prepareCommand(options: CheckOptions) {
    if (!hooks.limitsEnv) return { program: locate(options.env, system), env: options.env };
    const env = { ...options.env, ...hooks.limitsEnv };
    return { program: await auxiliary({ ...options, env }, homeOf(env)), env };
  }
  /** Unknown where the program did not say in time, which leaves the check time to answer. */
  async function askSignedIn(program: AcpProgram, options: CheckOptions): Promise<AcpSignIn> {
    const controller = new AbortController();
    const stop = () => controller.abort();
    options.signal.addEventListener("abort", stop, { once: true });
    const timer = clock.setTimeout(stop, signInCheckMs);
    const asked = { ...options, signal: controller.signal };
    try {
      if (hooks.headlessSignedIn) {
        const env = { ...options.env, ...hooks.limitsEnv };
        const run = await headlessCommand(asked, async () => ({ program, env }));
        return await hooks.headlessSignedIn(run, options.env);
      }
      return await isolatedAcp(
        hooks,
        asked,
        clock,
        async () => program,
        initializeParams(hooks),
        learn,
        { initialized: async (reply) => hooks.initializeSignedIn?.(reply) ?? { known: undefined } },
      );
    } catch {
      return { known: undefined };
    } finally {
      clock.clearTimeout(timer);
      options.signal.removeEventListener("abort", stop);
    }
  }
  const title = titleOperation(
    hooks,
    clock,
    (options) => auxiliary(options, options.folder),
    initializeParams(hooks),
    learn,
  );
  return {
    ...(title && { title }),
    ...(hooks.readLimits && {
      readLimits: acpLimits(hooks.readLimits, prepareCommand),
    }),
    ...(hooks.tools && {
      agentDesktops: true,
      tools: needsOpeningProof(hooks) ? "http-after-proof" : "http",
    }),
    id: hooks.id,
    cliCommand: cliProgram(hooks.program.file, hooks.args).name,
    ...(hooks.setup && {
      setup: {
        install: hooks.setup.install,
        ...(hooks.setup.signIn && { signIn: { program: locate, args: hooks.setup.signIn.args } }),
      },
    }),
    name,
    permissionModes: offeredModes(hooks),
    ...(hooks.sessionModelDefaults &&
      (hooks.custom || hooks.id === "copilot") && { sessionModelDefaults: true }),
    reopenMode: hooks.reopenMode,
    skills: hooks.skills,
    capabilities: {
      models: hooks.models ?? false,
      compact: hooks.compactCommand !== undefined,
      contextUsage: hooks.contextUsage ?? false,
      limits: !!hooks.readLimits,
      limitStop: !!hooks.limitStop,
      spendReset: false,
      subagents: false,
      stopSubagent: false,
      relayedServers: !!hooks.tools && !needsOpeningProof(hooks) && !!hooks.relayedServers,
      steer: hooks.steer !== undefined,
      commands: hooks.commands ?? false,
      images: hooks.images ?? false,
      files: hooks.files ?? false,
      get audio() {
        return heard.audio;
      },
    },
    usesInheritedModel: hooks.models,
    cli: (options, reference) =>
      acpCli(
        hooks,
        options,
        clock,
        (folder) => auxiliary(options, folder),
        initializeParams(hooks),
        learn,
        reference,
      ),
    listModels: async (options) => {
      if (!hooks.models) return [];
      if (hooks.headlessModels) {
        try {
          const run = await headlessCommand(options, prepareCommand);
          const inspect = new Set(options.addedModelIds);
          const models = await hooks.headlessModels(run, options.clean, inspect);
          if (inspect.size && models.length) {
            try {
              await isolatedAcp(
                hooks,
                options,
                clock,
                (folder) => auxiliary(options, folder),
                initializeParams(hooks),
                learn,
                (session) => inspectModelLevels(session, options, models, inspect),
              );
            } catch {
              options.signal.throwIfAborted();
            }
          }
          if (!models.length || options.signal.aborted) throw new Error(sessionlessFailure);
          return models;
        } catch {
          throw new Error(sessionlessFailure);
        }
      }
      return listAcpModels(
        hooks,
        options,
        clock,
        (folder) => auxiliary(options, folder),
        initializeParams(hooks),
        learn,
      );
    },
    async open(open) {
      const program = locate(open.env, system);
      if (program === undefined) throw new Error(acpTexts.notInstalled(name));
      const isolation = open.trusted ? undefined : (hooks.untrusted ?? "refuse");
      if (isolation === "refuse") throw new UntrustedError(acpTexts.untrusted(name));
      checkFolder(open.folder);
      const version = await versionOf(program, open.env, open.folder, undefined, isolation?.args);
      open.log(
        `Starting ${hooks.id} ${formatVersion(version)} at ${program.command} for session ${open.sessionId}`,
      );
      const create = (options: AdapterOpenOptions) =>
        new AcpSession(options, program, hooks, clock, heard, system);
      return hooks.opening ? launchSession(open, create) : create(open);
    },
    async check({ env, clean, signal, system }) {
      const program = locate(env, system);
      if (program === undefined) {
        return { state: "missing", version: null, message: acpTexts.missing(name) };
      }
      const run = { system, command: program.command, env, cwd: homeOf(env), clock, signal };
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
      if (signedIn === undefined) {
        if (!hooks.initializeSignedIn && !hooks.headlessSignedIn)
          return { state: "ready", version: found };
        const { known, note } = await askSignedIn(program, { env, clean, signal });
        if (known === false)
          return { state: "signed-out", version: found, message: acpTexts.signedOut(name) };
        return {
          state: "ready",
          version: found,
          ...(known === undefined && { signInUnknown: true }),
          ...(note && { message: note }),
        };
      }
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
export function initializeParams(hooks: AcpHooks, promptSuggestions = false) {
  const capabilities: UnstableClientCapabilities = {
    ...clientCapabilities,
    ...(hooks.custom && { auth: { terminal: true } }),
    ...(promptSuggestions && {
      session: { ...clientCapabilities.session, promptSuggestions: {} },
    }),
  };
  if (hooks.clientMeta) capabilities._meta = { ...capabilities._meta, ...hooks.clientMeta };
  return {
    protocolVersion: PROTOCOL_VERSION,
    clientInfo: { name: "whaleshark", title: "Whaleshark", version: serverApp.version },
    clientCapabilities: capabilities,
  };
}

interface Heard {
  audio: boolean;
}

export function validateInitialize(hooks: AcpHooks, result: unknown) {
  const { name } = hooks;
  const initialized = readInitialize(result);
  if (initialized === undefined) throw new AcpFailure(acpTexts.unreadableAnswer(name));
  if (initialized.protocolVersion !== PROTOCOL_VERSION) {
    throw new AcpFailure(acpTexts.protocolVersion(name));
  }
  if (isObject(result) && hooks.clientAccepted?.(result._meta) === false)
    throw new AcpFailure(acpTexts.modeUnavailable(name));
  if (hooks.authMeta && !advertised(result, hooks.authMethod!))
    throw new AcpFailure(acpTexts.signedOutTurn(name));
  return initialized.facts;
}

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
  readonly #tools: AcpTools;
  #phase: Phase = { type: "idle" };
  #link: AcpLink | undefined;
  #agent: AgentProcess | undefined;
  #sessionId: string | undefined;
  #facts: AgentFacts = noFacts;
  get canResume() {
    return this.#facts.load || this.#facts.resume;
  }
  #evidence?: AcpOpening;
  readonly #modes: AcpModes;
  readonly #requests: AcpRequests;
  readonly #models: AcpModels;
  #changing?: Promise<ModelSwitch>;
  #steering?: AcpSteering;
  #answered = false;
  #preparing = false;
  #canCompact = false;
  #switching?: Promise<ModeSwitch>;
  #restoring?: Promise<void>;
  #opened = false;
  #opening: Promise<AcpFailure | undefined> | undefined;
  #stopAsked = false;
  #prompted = false;
  #answersBetween: boolean;
  #deliberate = false;
  #cancelling?: Promise<void>;
  #closing: Promise<void> | undefined;
  #outputEnded = false;
  #exit: ProcessExit | undefined;
  #exitReported = false;
  #exited: Promise<void>;
  #resolveExited: () => void = () => {};

  readonly #heard: Heard;
  readonly #system: Programs;

  constructor(
    open: AdapterOpenOptions,
    program: AcpProgram,
    hooks: AcpHooks,
    clock: SessionClock,
    heard: Heard,
    system: Programs,
  ) {
    this.#system = system;
    this.#heard = heard;
    this.#open = open;
    this.#program = program;
    this.#hooks = hooks;
    this.#clock = clock;
    this.#answersBetween = !hooks.opening;
    this.#modes = new AcpModes(hooks, open.mode, clock, open.clean, (line) => open.log(line));
    this.#exited = new Promise((resolve) => (this.#resolveExited = resolve));
    this.#mapping = new AcpMapping(hooks, {
      folder: open.folder,
      clean: open.clean,
      report: (event) => open.report(event),
      drop: (reason) => open.drop(reason),
      log: (line) => open.log(`${line} in session ${open.sessionId}`),
    });
    this.#tools = new AcpTools(hooks, open.tools, (text) => {
      open.log(text);
      this.#mapping.notice(text);
    });
    this.#models = new AcpModels(hooks, open.clean, (id, name) => this.#mapping.model(id, name));
    this.#requests = new AcpRequests(
      {
        clean: open.clean,
        name: hooks.name,
        report: (event) => open.report(event),
        log: (line) => open.log(`${hooks.id} ${line} in session ${open.sessionId}`),
        overflow: () => this.#fail(acpTexts.overflow(hooks.name)),
        onceOnly: !!hooks.opening,
        verifyDenials: !!hooks.permissionOption,
        verified: (opening) => (opening ? !this.#modes.selectingSettings : this.#modes.verified),
        preAllowed: (call) =>
          !hooks.opening &&
          this.#modes.verified &&
          !this.#modes.customMode &&
          this.#modes.mode !== "full-access" &&
          this.#tools.allows(call, this.#modes.mode),
      },
      this.#mapping,
    );
  }

  get closing() {
    return !!this.#evidence && this.#ended();
  }

  startTurn(
    text: string,
    attachments: readonly AdapterAttachment[] = [],
    _messageStart = 0,
    restartContext?: RestartContext,
  ) {
    return this.#start(text, attachments, false, restartContext);
  }

  compact() {
    const command = this.#hooks.compactCommand;
    if (command) return this.#start("/" + command, [], true);
  }

  async #start(
    text: string,
    attachments: readonly AdapterAttachment[],
    manual: boolean,
    restartContext?: RestartContext,
  ) {
    const opening = this.#phase.type === "idle";
    if (opening) {
      this.#mapping.beginTurn(manual);
      void this.prepare();
    }
    const failure = await this.#opening;
    if (failure !== undefined) {
      if (!opening) return;
      throw new Error(failure.message);
    }
    const { type } = this.#phase;
    if (type === "closed") return;
    if (type !== "ready") throw new Error(acpTexts.didNotStart(this.#hooks.name));
    if (this.#processGone) return;
    if (this.#prompted && !(await this.#passUpdatesOfLastTurn())) return;
    if (!opening) this.#mapping.beginTurn(manual);
    const link = this.#link;
    const sessionId = this.#sessionId;
    if (!link || !sessionId) return;
    this.#preparing = true;
    let params;
    try {
      params = await acpInput(
        this.#hooks,
        this.#facts.prompt,
        sessionId,
        () => link.nextId,
        text,
        attachments,
        undefined,
        restartContext,
      );
      while (this.#switching || this.#restoring || this.#changing)
        await (this.#switching ?? this.#restoring ?? this.#changing);
      const acp = this.#open.acp;
      if (acp?.choices.length) {
        const kept = await this.#applyOptions(acp.choices);
        if (kept.length !== acp.choices.length) {
          acp.choices = kept;
          acp.report(this.#offered, kept);
        }
      }
    } finally {
      this.#preparing = false;
    }
    if (this.#phase.type !== "ready" || this.#processGone) return;
    if (!this.#modes.verified) throw new Error(acpTexts.modeUnavailable(this.#hooks.name));
    const confirmed = this.#confirmed;
    const current = this.#models.selection;
    if (
      confirmed &&
      (confirmed.model !== current?.model ||
        confirmed.level !== current.level ||
        confirmed.tier !== current.tier)
    )
      throw new AcpFailure(
        "Copilot changed the model, effort or context window. Reopen the session.",
      );
    if (this.#stopAsked) {
      this.#stopAsked = false;
      this.#mapping.endTurn({ outcome: "interrupted" });
      return;
    }
    if (manual && !this.#canCompact) throw new Error(acpTexts.noCompact(this.#hooks.name));
    this.#prompt(params);
  }

  /**
   * An agent may still write updates of a turn after its answer, and ACP does not say which turn
   * an update belongs to.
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

  steer(key: string, text: string, attachments: readonly AdapterAttachment[]): void {
    const phase = this.#phase;
    const accepting = () =>
      this.#phase === phase &&
      phase.type === "prompting" &&
      !phase.cancelSent &&
      !this.#answered &&
      !this.#outputEnded &&
      this.#modes.verified &&
      !this.#changing &&
      !this.#switching;
    if (!accepting() || !this.#sessionId || !this.#link) return;
    this.#steering?.send(
      key,
      text,
      attachments,
      this.#hooks,
      this.#facts.prompt,
      this.#sessionId,
      this.#link,
      accepting,
    );
  }

  answer(key: string, answer: PersonAnswer): void {
    this.#requests.answer(key, answer);
  }

  #offered: OfferedOptions = [];
  #modeReport?: unknown;
  #modeOption?: string;
  #observeOptions(answer: unknown) {
    if (!this.#open.acp || !isObject(answer)) return;
    if (Array.isArray(answer.configOptions) || isObject(answer.modes)) {
      const next = selections(answer, this.#open.clean);
      if (Array.isArray(answer.configOptions)) {
        const selector: unknown = answer.configOptions.find(
          (row: unknown) => isObject(row) && row.category === "mode",
        );
        this.#modeOption = isObject(selector) ? readId(selector.id) : undefined;
      }
      if (!answer.modes) next.push(...this.#offered.filter((item) => item.id === legacyMode));
      this.#offered = next;
    }
    if (typeof answer.currentModeId === "string") {
      const mode = this.#offered.find((item) => item.id === (this.#modeOption ?? legacyMode));
      if (mode) mode.currentValue = answer.currentModeId;
    }
    this.#open.acp.report(this.#offered);
  }

  #updateOptions(update: Fields) {
    const mode = this.#modeOption ?? legacyMode;
    this.#observeOptions(update);
    if (update.sessionUpdate === "config_option_update") this.#models.observe(update);
    const acp = this.#open.acp;
    if (
      !acp?.choices.length ||
      !this.#prompted ||
      this.#preparing ||
      this.#switching ||
      this.#changing ||
      this.#restoring
    )
      return this.#modes.update(update);
    const choices = acp.choices.flatMap((item) => {
      const row = this.#offered.find((option) => option.id === item.id);
      if (
        !row ||
        row.currentValue === item.value ||
        !row.choices.some((choice) => choice.value === row.currentValue)
      )
        return [item];
      const now = { id: item.id, value: row.currentValue };
      // A mode that Permissions set is not the person's own choice of mode.
      return this.#permissionChoice(now) ? [] : [now];
    });
    if (
      choices.length === acp.choices.length &&
      choices.every((item, i) => item === acp.choices[i])
    )
      return this.#modes.update(update);
    this.#modes.choices = choices;
    const restore = this.#modes.update(update);
    if (!restore && this.#modes.verified) {
      acp.choices = choices.filter(
        (item) => item.id === mode || this.#offered.some((option) => option.id === item.id),
      );
      acp.report(this.#offered, acp.choices);
    }
    this.#modes.choices = acp.choices;
    return restore;
  }

  /** Whether this choice names a mode that only Permissions may set. */
  #permissionChoice(item: AcpSelection[number]) {
    return item.id === (this.#modeOption ?? legacyMode) && this.#modes.ownsMode(item.value);
  }

  /** Applies the choices and returns the ones kept: a mode of Permissions is never applied. */
  async #applyOptions(given: AcpSelection) {
    const link = this.#link;
    const sessionId = this.#sessionId;
    if (!link || !sessionId || !this.#modes.verified)
      throw new AcpFailure(acpTexts.modeUnavailable(this.#hooks.name));
    const choices = given.filter((item) => !this.#permissionChoice(item));
    this.#modes.choices = choices;
    for (const item of choices) {
      const invalid = invalidChoice(this.#offered, [item]);
      if (invalid) throw new AcpFailure(invalid);
      const row = this.#offered.find((option) => option.id === item.id)!;
      if (row.currentValue === item.value) continue;
      const failure = new AcpFailure("The agent refused the choice for " + row.name + ".");
      const before = this.#models.selection;
      try {
        if (item.id === legacyMode) {
          this.#modeReport = undefined;
          const reply = await link.request(
            "session/set_mode",
            { sessionId, modeId: item.value },
            9000,
          );
          if (!confirmedMode(reply, item.value, this.#modeReport)) throw failure;
          const currentModeId = item.value;
          this.#observeOptions({ currentModeId });
          this.#modes.update({ sessionUpdate: "current_mode_update", currentModeId });
        } else {
          await link.request(
            "session/set_config_option",
            { sessionId, configId: item.id, value: item.value },
            9000,
            (answer) => {
              if (!isObject(answer) || !Array.isArray(answer.configOptions)) return;
              this.#observeOptions(answer);
              this.#models.observe(answer);
              this.#modes.update({ ...answer, sessionUpdate: "config_option_update" });
            },
          );
        }
        await link.settled();
        if (
          !this.#modes.verified ||
          before?.model !== this.#models.selection?.model ||
          before?.level !== this.#models.selection?.level
        )
          throw failure;
      } catch {
        throw failure;
      }
    }
    for (const item of choices) {
      const row = this.#offered.find((option) => option.id === item.id);
      if (row?.currentValue !== item.value)
        throw new AcpFailure("The agent did not confirm " + (row?.name ?? item.id) + ".");
    }
    return choices;
  }

  async setModel(
    model: string | null,
    level: string | null,
    _ultra?: boolean,
    _fast?: boolean,
    contextTier?: string,
    choices?: AcpSelection,
  ): Promise<ModelSwitch> {
    if (!this.#hooks.models && !choices)
      return { outcome: "refused", text: acpTexts.modelSwitch(this.#hooks.name) };
    const failed = { outcome: "failed", text: acpTexts.modelRefused(this.#hooks.name) } as const;
    if (this.#changing) return failed;
    if (this.#phase.type === "idle") {
      if (choices && this.#open.acp) this.#open.acp.choices = choices;
      this.#open = {
        ...this.#open,
        model,
        thinkingLevel: level,
        contextTier,
        onModelFallback: undefined,
      };
      return { outcome: "switched" };
    }
    const previous = this.#switching;
    let timer: unknown;
    try {
      const timeout = new Promise<ModelSwitch>((resolve) => {
        timer = this.#clock.setTimeout(() => {
          this.#fail(failed.text);
          resolve(failed);
        }, 9500);
      });
      this.#changing = (async () => {
        await this.#opening;
        await previous;
        await this.#restoring;
        for (const item of choices ?? []) {
          const row = this.#offered.find((option) => option.id === item.id);
          if (!this.#permissionChoice(item) || row?.currentValue === item.value) continue;
          const name = row?.choices.find((choice) => choice.value === item.value)?.name;
          return {
            outcome: "refused" as const,
            text: `Choose ${name ?? item.value} in Permissions. It is not a separate mode.`,
          };
        }
        const switched = this.#hooks.models
          ? await this.#change(model, level, contextTier)
          : { outcome: "switched" as const };
        if (switched.outcome === "switched" && this.#open.acp) {
          let kept;
          try {
            kept = await this.#applyOptions(choices ?? this.#open.acp.choices);
          } catch (error) {
            const text = error instanceof AcpFailure ? error.message : failed.text;
            this.#fail(text);
            return { outcome: "failed" as const, text };
          }
          if (choices) this.#open.acp.choices = kept;
        }
        return switched;
      })();
      return await Promise.race([this.#changing, timeout]);
    } catch {
      this.#fail(failed.text);
      return failed;
    } finally {
      this.#clock.clearTimeout(timer);
      this.#changing = undefined;
    }
  }

  #confirmed?: { model: string; level: string | null; tier?: string };
  async #change(
    model: string | null,
    level: string | null,
    contextTier?: string,
  ): Promise<ModelSwitch> {
    const text = contextTier ? acpTexts.contextRefused : acpTexts.modelRefused(this.#hooks.name);
    const failed = { outcome: "failed", text } as const;
    if (!this.#link || !this.#sessionId || this.#ended() || !this.#modes.verified) return failed;
    const result = await this.#models.change(
      model,
      level,
      this.#link,
      this.#sessionId,
      (answer) => {
        this.#observeOptions(answer);
        return (
          (!this.#hooks.sessionModelDefaults ||
            this.#hooks.custom ||
            !!this.#hooks.opening ||
            currentMode(answer) !== undefined) &&
          !this.#modes.update({ ...answer, sessionUpdate: "config_option_update" }) &&
          this.#modes.verified
        );
      },
      () => this.#fail(text),
      contextTier,
    );
    if (result.outcome === "switched" && this.#hooks.id === "copilot")
      this.#confirmed = this.#models.selection;
    if (this.#ended() || this.#outputEnded) return failed;
    if (!this.#modes.verified) {
      this.#fail(text);
      return failed;
    }
    return result;
  }

  interrupt(): void {
    this.#requests.end();
    const phase = this.#phase;
    if (phase.type === "opening" && this.#open.tools) {
      this.#mapping.endTurn({ outcome: "interrupted" });
      void this.close();
      return;
    }
    if (
      phase.type === "opening" ||
      phase.type === "between" ||
      (phase.type === "ready" &&
        (this.#preparing || this.#changing || this.#switching || this.#restoring))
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
    if (this.#changing) await this.#changing;
    if (this.#phase.type === "opening") await this.#opening;
    if (this.#restoring) await this.#restoring;
    const result = await this.#select(mode);
    if (result.outcome !== "switched" && !this.#modes.verified && this.#opened) {
      await this.#restore();
    }
    return result;
  }

  async #select(mode: PermissionMode, limit = requestMs): Promise<ModeSwitch> {
    const link = this.#link;
    if (!link || !this.#sessionId || this.#ended())
      return { outcome: "failed", text: acpTexts.didNotStart(this.#hooks.name) };
    const prior = this.#hooks.sessionModelDefaults && this.#models.selection;
    const result = await this.#modes.select(mode, link, this.#sessionId, limit, (answer) => {
      this.#observeOptions(answer);
      this.#models.observe(answer);
    });
    if (this.#ended()) return { outcome: "failed", text: acpTexts.didNotStart(this.#hooks.name) };
    if (
      prior &&
      (prior.model !== this.#models.selection?.model ||
        prior.level !== this.#models.selection?.level ||
        prior.tier !== this.#models.selection?.tier)
    ) {
      const text = acpTexts.modelRefused(this.#hooks.name);
      this.#fail(text);
      return { outcome: "failed", text };
    }
    if (this.#modes.verified) this.#requests.verified();
    return result;
  }

  get #processGone() {
    return this.#outputEnded || this.#exit !== undefined;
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
    this.#tools.release();
    const link = this.#link;
    const sessionId = this.#sessionId;
    this.#evidence?.finish();
    const sendClose =
      (!this.#evidence || this.#opened) &&
      link !== undefined &&
      sessionId !== undefined &&
      this.#facts.close &&
      this.#exit === undefined &&
      this.#phase.type !== "exited";
    this.#phase = { type: "closed" };
    this.#requests.end();
    this.#modes.close();
    this.#steering?.close();
    this.#mapping.close();
    if (!this.#exit && link) await Promise.all([link.repliesQueued(), this.#cancelling]);
    if (sendClose) {
      const connection = link;
      async function closeSession() {
        try {
          await connection.request("session/close", { sessionId }, closeMs);
        } catch {
          return;
        }
      }
      await closeSession();
    }
    link?.close();
    await this.#agent?.close();
    if (this.#exit === undefined) this.#reportExited();
    await this.#exited;
  }

  prepare() {
    if (this.#hooks.opening)
      this.#evidence = new AcpOpening(this.#hooks.opening, this.#clock, this.#modes.mode);
    this.#opening = this.#runOpen();
    return this.#opening;
  }

  #unconfirmed() {
    if (this.#evidence?.reason === "ended") return acpTexts.didNotStart(this.#hooks.name);
    return acpTexts.unconfirmed(
      this.#hooks.name,
      this.#modes.mode,
      this.#evidence?.policy ?? "no policy",
    );
  }

  async #runOpen(): Promise<AcpFailure | undefined> {
    this.#phase = { type: "opening" };
    try {
      await this.#openProcess();
      if (this.#phase.type === "opening") this.#phase = { type: "ready" };
      return undefined;
    } catch (error) {
      if (this.#deliberate) return undefined;
      const refused = this.#evidence?.reason;
      if (this.#evidence && this.#evidence.state !== "accepted")
        this.#open.rawLog(
          JSON.stringify({ refusal: refused ?? "missing", policy: this.#evidence.policy }),
        );
      this.#tools.release(true);
      const failure = refused
        ? new AcpFailure(this.#unconfirmed())
        : error instanceof AcpFailure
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
      if (this.#system.windows)
        throw this.#startFailure(error instanceof Error ? error.cause : error);
      throw new AcpFailure(
        error instanceof Error
          ? this.#open.clean.cut(error.message, maxErrorLength)
          : acpTexts.didNotStart(name),
      );
    }
    await this.#initialize();
    const { authMethod } = this.#hooks;
    if (authMethod !== undefined) {
      const answered = await this.#ask("authenticate", authentication(this.#hooks), requestMs);
      if ("error" in answered) throw this.#failureOf(answered.error);
    }
    if (this.#hooks.images && !this.#facts.prompt.image) this.#open.log(acpTexts.noImage(name));
    const evidence = this.#evidence;
    const deadline = this.#clock.now() + requestMs;
    evidence?.begin(requestMs, () => link.close());
    const answer = await this.#startConversation(link, this.#open.reference);
    if (evidence) {
      evidence.observe({ type: "reply", result: answer, sessionId: this.#sessionId! });
      await evidence.wait();
      await link.settled();
      if (this.#deliberate) return;
      if (evidence.state !== "accepted") throw new AcpFailure(this.#unconfirmed());
      const event = evidence.confirmedEvent();
      if (event) link.writeRaw(event);
    }
    const fresh = this.#open.reference === undefined;
    this.#observeOptions(answer);
    this.#models.observe(answer, fresh, !fresh && this.#facts.resume);
    if (this.#open.modelDefaultsFile && this.#sessionId) {
      try {
        this.#models.conversationDefaults(this.#open.modelDefaultsFile, this.#sessionId, fresh);
      } catch {
        this.#open.log(
          `Cannot ${fresh ? "save" : "read"} model defaults for session ${this.#open.sessionId}`,
        );
      }
    }
    if (!fresh && this.#open.thinkingLevel === null) this.#models.keepLevel();
    const mode = this.#modes.mode;
    const result =
      this.#modes.open(answer, evidence?.state === "accepted") ??
      (await this.#select(mode, evidence?.remaining));
    if (this.#open.tools?.activate && this.#clock.now() > deadline && !evidence)
      throw new AcpFailure(acpTexts.didNotAnswer(name));
    if (evidence?.late) {
      evidence.refuse("late");
      throw new AcpFailure(this.#unconfirmed());
    }
    if (result.outcome !== "switched") {
      if (evidence) {
        evidence.refuse("mode-other");
        throw new AcpFailure(this.#unconfirmed());
      }
      if (result.outcome === "refused")
        this.#open.report({ type: "mode-refused", mode, text: result.text });
      throw new AcpFailure(result.text);
    }
    if (this.#hooks.custom && !this.#hooks.models && this.#open.model !== null)
      throw new AcpFailure(acpTexts.modelRefused(name));
    const { model, thinkingLevel, onModelFallback } = this.#open;
    const selected = this.#models.selection;
    const restore = onModelFallback
      ? model !== null &&
        (selected?.model !== model || (thinkingLevel !== null && selected.level !== thinkingLevel))
      : (!fresh && this.#models.resetOnResume) || model !== null || thinkingLevel !== null;
    if (this.#hooks.models && restore) {
      const choice = await this.#change(model, thinkingLevel, this.#open.contextTier);
      if (choice.outcome !== "switched") {
        if (!onModelFallback || this.#stopAsked || this.#ended() || !this.#modes.verified)
          throw new AcpFailure(choice.text);
        onModelFallback();
      }
    }
    if (fresh && evidence) this.#open.report({ type: "reference", reference: this.#sessionId! });
    this.#opened = true;
    await link.settled();
    this.#tools.activate(
      this.#modes.verified && !this.#ended() && (!evidence || evidence.state === "accepted"),
    );
  }

  #startProcess(): AcpLink {
    const open = this.#open;
    const evidence = this.#evidence;
    const refuse = () => {
      evidence?.refuse();
      if (this.#opened) this.#fail(this.#unconfirmed());
      else this.#link?.close();
    };
    let pendingReference = this.#hooks.referenceOnPrompt && open.reference === undefined;
    const link = new AcpLink({
      clean: open.clean,
      onPromptWritten: () => {
        if (pendingReference && this.#sessionId && !this.#ended() && !this.#outputEnded) {
          pendingReference = false;
          open.report({ type: "reference", reference: this.#sessionId });
        }
      },
      ...(evidence && {
        onInvalidLine: refuse,
        onNotification: (method: string, params: unknown, early: boolean) => {
          if (!evidence.observe({ type: "notification", method, params, early })) return false;
          if (evidence.state === "refused") {
            refuse();
          } else {
            const event = evidence.confirmedEvent();
            if (event) link.writeRaw(event);
          }
          return true;
        },
      }),
      token: open.tools?.token,
      write: (text, written) => {
        if (evidence?.state === "refused" || this.#outputEnded || this.#exit || !this.#agent)
          written("skipped");
        else this.#agent.write(text, written);
      },
      pauseOutput: () => this.#agent?.pauseOutput(),
      resumeOutput: () => this.#agent?.resumeOutput(),
      omitInputFields: this.#hooks.omitInputFields,
      rawLog: (text) => open.rawLog(evidence ? text.replaceAll(evidence.id, "[private]") : text),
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
      this.#agent = spawnAgentProcess(
        {
          command: this.#program.command,
          args: [
            ...this.#program.args,
            ...(this.#hooks.opening?.args(this.#modes.mode) ?? this.#hooks.args),
            ...(this.#open.copilotAgent ? ["--agent", this.#open.copilotAgent] : []),
            ...this.#tools.args,
            ...(this.#isolation()?.args ?? []),
          ],
          env: open.env,
          folder: open.folder,
          sessionId: open.sessionId,
          log: open.log,
          rawLog: (text) => link.stderr(text),
          processes: open.processes,
          clock: this.#clock,
          onOutput: (text) => link.push(text),
          onOutputEnd: () => {
            if (this.#link !== link) return;
            this.#outputEnded = true;
            if (evidence && this.#phase.type === "opening") evidence.refuse("ended");
            else evidence?.finish();
            this.#tools.release(this.#phase.type === "opening");
            if (this.#phase.type === "opening" && (open.tools || evidence)) link.close();
            this.#requests.end();
            this.#modes.close();
            void this.#agent?.close();
          },
          onExit: (exit) => {
            if (this.#link === link) this.#processEnded(exit);
          },
        },
        this.#system,
      );
    } catch (error) {
      throw this.#startFailure(error);
    }
    return link;
  }

  #startFailure(error: unknown) {
    const reason = error instanceof ProgramRefusal ? this.#agentText(error.message) : undefined;
    return new AcpFailure(reason ?? acpTexts.didNotStart(this.#hooks.name));
  }

  async #initialize(): Promise<void> {
    const { name } = this.#hooks;
    const answered = await this.#ask(
      "initialize",
      initializeParams(this.#hooks, this.#open.promptSuggestions),
      initializeMs,
      acpTexts.didNotStart(name),
    );
    if ("error" in answered) {
      if (this.#evidence) throw this.#failureOf(answered.error);
      throw new AcpFailure(this.#agentText(answered.error.message) ?? acpTexts.didNotStart(name));
    }
    this.#facts = validateInitialize(this.#hooks, answered.result);
    this.#heard.audio = this.#facts.prompt.audio;
    this.#models.initialize(answered.result);
    const evidence = this.#evidence;
    evidence?.observe({ type: "initialize", result: answered.result });
    if (evidence?.state === "signed-out") throw new AcpFailure(acpTexts.signedOutTurn(name));
    if (evidence?.state === "refused") throw new AcpFailure(this.#unconfirmed());
  }

  #isolation() {
    const isolation = this.#hooks.untrusted;
    return this.#open.trusted || isolation === "refuse" ? undefined : isolation;
  }

  async #startConversation(link: AcpLink, reference: string | undefined): Promise<unknown> {
    const { name } = this.#hooks;
    const { folder, sessionId: id } = this.#open;
    const params = {
      cwd: folder,
      mcpServers: this.#tools.servers(
        this.#facts.mcp.http,
        needsOpeningProof(this.#hooks) || this.#hooks.modeAllowed?.(this.#modes.mode, []) === false,
      ),
      _meta: this.#evidence?.metadata ?? this.#isolation()?.settings,
    };
    const limit = this.#evidence ? undefined : requestMs;
    const method = this.#facts.resume
      ? "session/resume"
      : this.#facts.load
        ? "session/load"
        : undefined;
    if (method === undefined && (!this.#hooks.custom || reference !== undefined)) {
      this.#open.log(`${this.#hooks.id} in session ${id} advertises neither resume nor load`);
      throw new AcpFailure(acpTexts.noResume(name));
    }
    if (reference === undefined) {
      const answered = await this.#ask("session/new", params, limit);
      if ("error" in answered) throw this.#failureOf(answered.error);
      const sessionId = readSessionId(answered.result);
      if (sessionId === undefined) {
        this.#evidence?.refuse();
        throw new AcpFailure(
          this.#evidence ? this.#unconfirmed() : acpTexts.unreadableAnswer(name),
        );
      }
      this.#sessionId = sessionId;
      if (this.#earlyCommands) {
        this.#update(this.#earlyCommands);
        this.#earlyCommands = undefined;
      }
      this.#mapping.setSession(sessionId);
      if (!this.#evidence && !this.#hooks.referenceOnPrompt)
        this.#open.report({ type: "reference", reference: sessionId });
      return answered.result;
    }
    if (!readId(reference)) throw new AcpFailure(acpTexts.unreadableAnswer(name));
    this.#sessionId = reference;
    this.#mapping.setSession(reference);
    const replaying = method === "session/load";
    if (replaying)
      link.startReplay((params) => {
        if (isObject(params) && params.sessionId === reference) this.#models.replay(params.update);
      });
    let answered: Answered;
    try {
      answered = await this.#ask(method!, { sessionId: reference, ...params }, limit);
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
    if (
      this.#open.tools?.activate &&
      isObject(answered.result) &&
      "sessionId" in answered.result &&
      answered.result.sessionId !== reference
    )
      throw new AcpFailure(acpTexts.unreadableAnswer(name));
    return answered.result;
  }

  #earlyCommands?: unknown;
  #update(params: unknown) {
    if (this.#ended() || !isObject(params)) return;
    const { sessionId, update } = params;
    if (
      !this.#sessionId &&
      this.#open.acp &&
      isObject(update) &&
      update.sessionUpdate === "available_commands_update"
    ) {
      this.#earlyCommands = params;
      return;
    }
    if (sessionId && sessionId === this.#sessionId && isObject(update)) {
      if (
        update.sessionUpdate === "current_mode_update" ||
        update.sessionUpdate === "config_option_update"
      ) {
        if (update.sessionUpdate === "current_mode_update") this.#modeReport = update.currentModeId;
        if (
          this.#updateOptions(update) &&
          (this.#modes.selectingSettings || (this.#opened && !this.#restoring && !this.#changing))
        ) {
          const text = acpTexts.modeChanged(this.#hooks.name);
          this.#open.log(`${text} in session ${this.#open.sessionId}`);
          if (this.#phase.type === "prompting") this.#mapping.notice(text);
          if (this.#modes.selectingSettings) return;
          this.#restoring = this.#restore().finally(() => {
            this.#restoring = undefined;
          });
        }
        return;
      }
      if (update.sessionUpdate === "available_commands_update") {
        this.#canCompact = false;
        if (this.#hooks.commands || this.#hooks.compactCommand) {
          let valid = true;
          const commands = acpCommands(this.#hooks, update.availableCommands, (reason) => {
            if (reason === badCommandReason) valid = false;
            this.#open.drop(reason);
          });
          if (commands) {
            this.#canCompact =
              valid && commands.some((row) => row.name === this.#hooks.compactCommand);
            if (this.#hooks.commands) this.#open.report({ type: "commands", commands });
          }
        }
        return;
      }
      if (this.#phase.type === "prompting") {
        this.#steering?.receive(update);
        if (this.#answered) return;
        if (
          update.sessionUpdate === "usage_update" ||
          update.sessionUpdate === "compaction_update"
        ) {
          this.#mapping.conversation(update, !!this.#hooks.contextUsage);
          return;
        }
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

  #prompt(params: Awaited<ReturnType<typeof acpInput>>): void {
    const link = this.#link;
    const sessionId = this.#sessionId;
    if (link === undefined || sessionId === undefined) return;
    this.#phase = { type: "prompting", cancelSent: false };
    if (this.#hooks.reportsCost || this.#hooks.promptUsage)
      this.#mapping.startUsage(
        sessionId,
        this.#open,
        this.#hooks.promptUsage,
        this.#hooks.reportsCost,
      );
    this.#prompted = true;
    this.#answered = false;
    this.#steering =
      this.#hooks.steer && new AcpSteering(this.#hooks.steer, (event) => this.#open.report(event));
    link
      .request("session/prompt", params)
      .then(
        (result) => {
          if (this.#phase.type !== "prompting") return;
          this.#mapping.promptUsage(result);
          const tokens = !this.#phase.cancelSent && this.#hooks.promptTokens?.(result, sessionId);
          if (tokens) this.#open.report({ type: "usage", ...tokens, cost: null });
          this.#promptAnswered({ stopReason: isRecord(result) ? result.stopReason : undefined });
        },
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
      if (this.#phase.type !== "prompting") return;
      const limit = this.#phase.cancelSent ? undefined : quotaStop(this.#hooks.limitStop, error);
      const message =
        this.#hooks.opening && isObject(error.data) && typeof error.data.message === "string"
          ? this.#open.clean.line(error.data.message).trim() || error.message
          : error.message;
      this.#promptAnswered({ error: { code: error.code, message }, limit });
    } else if (
      (error instanceof PromptTooLarge || error instanceof TooManyRequests) &&
      this.#phase.type === "prompting"
    ) {
      this.#phase = { type: "ready" };
      this.#mapping.endTurn({
        outcome: "failed",
        error:
          error instanceof PromptTooLarge
            ? acpTexts.tooLarge
            : acpTexts.didNotAnswer(this.#hooks.name),
      });
    }
  }

  #promptAnswered(answer: Parameters<typeof promptAnswerEnd>[1]): void {
    if (this.#phase.type !== "prompting") return;
    this.#requests.end();
    this.#link?.finishText();
    this.#answered = true;
    const finish = () => this.#finish(answer);
    if (this.#steering)
      this.#steering.finish(this.#clock, requestMs, finish, () =>
        this.#fail(acpTexts.didNotAnswer(this.#hooks.name)),
      );
    else finish();
  }

  #finish(answer: Parameters<typeof promptAnswerEnd>[1]) {
    if (this.#phase.type !== "prompting") return;
    this.#steering?.close();
    const change = this.#restoring ?? this.#changing;
    if (change) {
      void change.then(() => this.#finish(answer));
      return;
    }
    if (this.#phase.cancelSent && "error" in answer) answer = { error: answer.error };
    this.#phase = { type: "ready" };
    this.#mapping.endTurn(
      promptAnswerEnd(this.#hooks.name, answer, this.#open.clean, (line) =>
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
        this.#sessionId &&
        session === this.#sessionId &&
        ((request === undefined && this.#facts.resume) ||
          (this.#modes.selectingSettings &&
            (request === undefined ||
              method === "session/set_mode" ||
              method === "session/set_config_option")))
      )
        return "opening";
      return;
    }
    if (this.#phase.type !== "prompting" || this.#phase.cancelSent || this.#answered) return;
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
    const changingSettings = this.#modes.selectingSettings && this.#switching !== undefined;
    if (!scope || (scope !== "opening" && !this.#modes.verified && !changingSettings))
      return cancel;
    return this.#requests.permission(
      id,
      params,
      scope === "child",
      scope === "opening",
      !changingSettings && this.#modes.canAdvance(scope === "child"),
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
    this.#tools.release(this.#phase.type === "opening");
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
    this.#steering?.close();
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
    limitMs: number | undefined,
    timedOutText = acpTexts.didNotAnswer(this.#hooks.name),
  ): Promise<Answered> {
    const { name } = this.#hooks;
    const link = this.#link;
    if (link === undefined) throw new AcpFailure(acpTexts.didNotStart(name));
    try {
      return { result: await link.request(method, params, limitMs) };
    } catch (error) {
      if (this.#evidence?.state === "refused") throw new AcpFailure(this.#unconfirmed());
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
    if (error.code === authenticationRequired && !conversationHeld.test(error.message)) {
      return new AcpFailure(acpTexts.signedOutTurn(this.#hooks.name));
    }
    return new AcpFailure(this.#agentText(error.message) ?? acpTexts.didNotStart(this.#hooks.name));
  }

  #agentText(message: string): string | undefined {
    if (this.#evidence) message = message.replaceAll(this.#evidence.id, "[private]");
    return /\S/u.test(message) ? this.#open.clean.cut(message, maxErrorLength) : undefined;
  }
}
