import { realpath } from "node:fs/promises";
import { openCodeCli } from "./cli-servers.ts";
import { readOpenCodeLimits } from "./opencode-limits.ts";
import { openCodeSkills } from "./skills/folders.ts";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { plainText } from "./clean-text.ts";
import { commandFor } from "./agent-commands.ts";
import { openCodeCommands, openCodeInput } from "./opencode-input.ts";
import {
  listOpenCodeModels,
  listOpenCodeProviders,
  ModelRefused,
  ModelUnlisted,
  OpenCodeModels,
} from "./opencode-models.ts";
import { clearOpenCodeInbox, OpenCodeSteering } from "./opencode-steering.ts";
import { interrupt, replaceChildRules, stopChildren } from "./opencode-children.ts";
import {
  startsWithCommand,
  type AgentCommand,
  type Answer,
  type PermissionMode,
} from "@whaleshark/protocol";
import { maxTurnRequests, OpenCodeRequests } from "./opencode-requests.ts";
import { SessionApprovals } from "./session-approval.ts";
import { OpenCodeMcp, toolActions } from "./opencode-mcp.ts";
import { onlyToolsRules, permissions, type Rule } from "./opencode-permissions.ts";
import { onlyToolsProblem } from "./opencode-only-tools.ts";
import { prepareCopy, OnlyToolsError, wingetAlone } from "./adapter.ts";
import type {
  AdapterCapabilities,
  AdapterAttachment,
  AdapterEvent,
  AdapterOpenOptions,
  AdapterSession,
  AgentAdapter,
  ModeSwitch,
  ModelSwitch,
  RestartContext,
} from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { checkFolder, type ProcessExit } from "./agent-process.ts";
import { findAgentProgram } from "./agent-program.ts";
import type { Programs } from "./program.ts";
import {
  compareVersions,
  formatVersion,
  minimumVersions,
  readProgramVersion,
} from "./agent-versions.ts";
import {
  fields,
  lostTouch,
  maxEventBytes,
  OpenCodeError,
  readEvents,
  requestMs,
} from "./opencode-http.ts";
import { OpenCodeTurn } from "./opencode-mapping.ts";
import { startOpenCode, type OpenCodeProgram, type PrivateServer } from "./opencode-process.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import { UntrustedError } from "./untrusted.ts";

function home(env: AgentEnvironment): string {
  return env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
}

export function installedOpenCode(
  env: AgentEnvironment,
  system?: Programs,
): OpenCodeProgram | undefined {
  return findAgentProgram("opencode", env, system);
}

interface Options {
  locate: (env: AgentEnvironment, system?: Programs) => OpenCodeProgram | undefined;
  clock?: SessionClock;
  omit?: (keyof AdapterCapabilities)[];
}

const supported: AdapterCapabilities = {
  steer: true,
  models: true,
  compact: true,
  contextUsage: true,
  limits: true,
  limitStop: true,
  spendReset: false,
  subagents: false,
  stopSubagent: false,
  relayedServers: false,
  commands: true,
  images: true,
  files: true,
  audio: false,
};

export function openCodeAdapter({
  locate,
  clock = systemSessionClock,
  omit = [],
}: Options): AgentAdapter {
  const capabilities = { ...supported };
  for (const key of omit) capabilities[key] = false;
  const minimum = minimumVersions.opencode;
  const outdated = (version: string) =>
    `OpenCode ${version} is older than ${formatVersion(minimum)}, the oldest version Whaleshark supports. Update OpenCode, then `;
  return {
    id: "opencode",
    name: "OpenCode",
    setup: {
      install: {
        command: "curl -fsSL https://opencode.ai/v2/install | bash",
        docs: "https://opencode.ai/docs",
        update: ["upgrade"],
        env: { VERSION: "" },
        windows: { command: "winget install --id Anomaly.OpenCode --exact " + wingetAlone },
      },
      signIn: {
        program: locate,
        providers: {
          canAdd: false,
          async manage(_, program, env) {
            const { signal } = new AbortController();
            const options = { env, signal, clean: plainText };
            return { providers: await listOpenCodeProviders(program, options, clock) };
          },
        },
        apiKeyArgs: ["auth", "login", "{provider}", "--method", "key"],
        args: ["auth", "login", "{provider}"],
        commonProviders: [
          { id: "opencode", name: "OpenCode" },
          { id: "openai", name: "OpenAI" },
          { id: "anthropic", name: "Anthropic" },
          { id: "github-copilot", name: "GitHub Copilot" },
          { id: "google", name: "Google Gemini" },
          { id: "openrouter", name: "OpenRouter" },
        ],
      },
    },
    permissionModes: [
      { mode: "ask", enforcedBy: "agent" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ],
    capabilities,
    skills: openCodeSkills,
    agentDesktops: true,
    tools: "http",
    copies: true,
    onlyTools: true,
    async readLimits(options) {
      return readOpenCodeLimits(locate(options.env), options);
    },
    usesInheritedModel: true,
    async cli(check, reference) {
      const program = locate(check.env);
      return program ? openCodeCli(program, check, clock, reference) : [];
    },
    async listModels(options) {
      const program = locate(options.env);
      if (!program) throw new Error("OpenCode is not installed on this connection.");
      return listOpenCodeModels(program, options, clock);
    },
    async check({ env, signal, system }) {
      const program = locate(env, system);
      if (!program)
        return {
          state: "missing",
          version: null,
          message: "OpenCode is not installed on this connection. Install it, then check again.",
        };
      const found = await readProgramVersion({
        ...program,
        system,
        cwd: home(env),
        env,
        signal,
        clock,
      });
      if (!found)
        return {
          state: "unknown",
          version: null,
          message:
            "Whaleshark could not read the version of OpenCode. Check that OpenCode runs, then check again.",
        };
      const version = formatVersion(found);
      if (compareVersions(found, minimum) < 0)
        return { state: "outdated", version, message: outdated(version) + "check again." };
      return { state: "ready", version };
    },
    async open({ tools, ...open }) {
      if (!open.trusted)
        throw new UntrustedError(
          "OpenCode cannot run in a folder that is not trusted yet. Trust the folder, then send the message again.",
        );
      const program = locate(open.env);
      if (!program)
        throw new Error(
          "OpenCode is not installed on this connection. Install it, then send the message again.",
        );
      checkFolder(open.folder);
      const mcp = new OpenCodeMcp(tools, open, clock);
      const session = new OpenCodeAdapterSession(open, mcp, async (signal, onExit) => {
        const version = await readProgramVersion({
          ...program,
          cwd: open.folder,
          env: open.env,
          signal,
          clock,
        });
        if (!version)
          throw new Error(
            "Whaleshark could not read the version of OpenCode, so it did not start it. Check that OpenCode runs, then send the message again.",
          );
        if (compareVersions(version, minimum) < 0)
          throw new Error(outdated(formatVersion(version)) + "send the message again.");
        open.log(
          `Starting OpenCode ${formatVersion(version)} at ${program.command} for session ${open.sessionId}`,
        );
        const server = await startOpenCode(program, open, clock, onExit, signal, !!mcp.token);
        return new OpenCodeSession(open, server, clock, capabilities, mcp);
      });
      if (tools && open.onlyTools)
        await prepareCopy(
          open.openingSignal,
          () => session.close(),
          () => session.prepare(tools.preAllowed),
        );
      return session;
    },
  };
}

type Turn = {
  id: string;
  phase: "preparing" | "submitted" | "enqueued" | "running";
  mapping: OpenCodeTurn;
  stopping: boolean;
  interruptSent?: boolean;
  submittedAt?: number;
  enqueuedAt?: number;
  acknowledged?: boolean;
  requests?: OpenCodeRequests;
  recovery?: Recovery;
  recoverRequests?: boolean;
  manual: boolean;
  pendingCommand?: boolean;
  pointRecorded?: boolean;
  images?: boolean;
  steering?: OpenCodeSteering;
  settling?: boolean;
  context?: Promise<void>;
  refresh?: boolean;
};

type Recovery = {
  deadline?: unknown;
  terminal?: string;
  live?: boolean;
  buffered: string[];
  bytes: number;
  timer?: unknown;
};

export class Reconnects {
  #times: number[] = [];
  take(now: number): boolean {
    this.#times = this.#times.filter((time) => now - time < 60_000);
    if (this.#times.length >= 5) return false;
    this.#times.push(now);
    return true;
  }
}

function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,1024}$/.test(id);
}

const placeholderTitle = /^(?:New|Child) session - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const refusal = "OpenCode refused this permission mode.";
const childrenStopped = "The permission mode was lowered, so the running subagents were stopped.";
class ModeRefused extends OpenCodeError {}

function modeError(error: unknown): never {
  if (error instanceof OpenCodeError && [400, 403, 422].includes(error.status))
    throw new ModeRefused(refusal);
  throw error;
}

export class OpenCodeSession {
  readonly #open: AdapterOpenOptions;
  readonly #server: PrivateServer;
  readonly #clock: SessionClock;
  #id: string | undefined;
  #acceptTitle?: (title: string) => void;
  #turn: Turn | undefined;
  #closed = false;
  #late = 0;
  #replyEvents = new Map<string, number>();
  readonly #approvals = new SessionApprovals();
  #mode: PermissionMode;
  #loweredRules?: Rule[];
  #released?: Promise<void>;
  #preparing?: Promise<void>;
  #switching?: Promise<ModeSwitch>;
  #failure?: string;
  #closing: Promise<void> | undefined;
  #settled: (() => void) | undefined;
  #exited = false;
  #processClosing = false;

  #capabilities: AdapterCapabilities;
  #models: OpenCodeModels;
  #modelChanges = new Set<Promise<ModelSwitch>>();
  #generation = 0;
  #images?: boolean;
  #promptModel?: { providerID: string; id: string; variant: string };
  #commands?: AgentCommand[];
  #reading?: Promise<void>;
  #dirty = false;
  #contextSeq = -1;
  readonly #mcp: OpenCodeMcp;
  #applied: readonly string[] = [];

  constructor(
    { tools, ...open }: AdapterOpenOptions,
    server: PrivateServer,
    clock: SessionClock,
    capabilities = supported,
    mcp = new OpenCodeMcp(tools, open, clock),
  ) {
    this.#mcp = mcp;
    if (mcp.token) server.http.protect(mcp.token);
    this.#capabilities = capabilities;
    server.http.reserveSessionCalls();
    this.#models = new OpenCodeModels(server.http, clock, open.clean);
    this.#open = open;
    this.#server = server;
    this.#mode = open.mode;
    this.#clock = clock;
    void this.#listen(server.events);
  }

  async prepare(names: readonly string[]): Promise<void> {
    await (this.#preparing = this.#prepare().finally(() => {
      this.#preparing = undefined;
    }));
    const problem =
      this.#failure ??
      (await onlyToolsProblem(this.#server.http, this.#id, onlyToolsRules(toolActions(names))));
    if (problem) throw new Error(problem);
  }

  async #rules(mode: PermissionMode) {
    if (this.#open.onlyTools) {
      this.#applied = this.#mcp.actions;
      return onlyToolsRules(this.#applied);
    }
    const config = mode === "full-access" ? undefined : await this.#server.http.get("/config");
    if (mode !== "full-access") {
      this.#mcp.checkConfiguration(config);
      if (this.#turn && !this.#turn.stopping && !this.#turn.settling) this.#mcp.notify();
    }
    const actions = this.#mcp.actions;
    this.#applied = actions;
    return permissions(mode, config, home(this.#open.env), actions);
  }

  async #replace(mode: PermissionMode) {
    const permissions = await this.#rules(mode);
    await this.#server.http.patch(`/session/${this.#id}`, { permissions }).catch(modeError);
    return permissions;
  }

  async #replaceAll(id: string, mode: PermissionMode): Promise<boolean> {
    const rules = await this.#replace(mode);
    this.#loweredRules = mode === "full-access" ? undefined : rules;
    if (this.#loweredRules) return this.#stopChildren(id, rules);
    await replaceChildRules(this.#server.http, id, rules).catch(() =>
      this.#open.drop("OpenCode could not update its subagents"),
    );
    return false;
  }

  async #stopChildren(id: string, rules: Rule[]): Promise<boolean> {
    try {
      return await stopChildren(this.#server.http, this.#clock, id, rules, () => !this.#turn);
    } catch (error) {
      if (error instanceof OpenCodeError && error.status === 401) throw error;
      throw new OpenCodeError(lostTouch);
    }
  }

  async #stopLateChild(id: string, rules: Rule[]) {
    try {
      if ((await this.#stopChildren(id, rules)) && this.#turn)
        this.#open.report({
          type: "item-added",
          key: randomUUID(),
          content: { kind: "notice", text: childrenStopped },
        });
    } catch (error) {
      this.#fail(error);
    }
  }

  setMode(mode: PermissionMode): Promise<ModeSwitch> {
    if (this.closed) return Promise.resolve({ outcome: "failed", text: lostTouch });
    if (!this.#id && !this.#preparing) {
      this.#mode = mode;
      return Promise.resolve({ outcome: "switched" });
    }
    if (this.#switching)
      return Promise.resolve({
        outcome: "failed",
        text: "Wait for OpenCode to finish switching modes, then try again.",
      });
    this.#switching = this.#switch(mode).finally(() => {
      this.#switching = undefined;
    });
    return this.#switching;
  }

  async #switch(mode: PermissionMode): Promise<ModeSwitch> {
    try {
      if (this.#preparing) await this.#preparing;
      if (this.closed) return { outcome: "failed", text: lostTouch };
      const stopped = this.#id !== undefined && (await this.#replaceAll(this.#id, mode));
      if (this.closed) return { outcome: "failed", text: lostTouch };
      if (mode !== this.#mode) this.#approvals.clear();
      this.#mode = mode;
      return { outcome: "switched", ...(stopped && { notice: childrenStopped }) };
    } catch (error) {
      if (!this.closed && error instanceof ModeRefused)
        return { outcome: "refused", text: refusal };
      if (error instanceof OpenCodeError && error.status === 409)
        return {
          outcome: "failed",
          text: "Stop the turn or wait for it to finish, then try again.",
        };
      this.#fail(error);
      return { outcome: "failed", text: lostTouch };
    }
  }

  #readCommands() {
    if (this.#reading) {
      this.#dirty = true;
      return this.#reading;
    }
    this.#reading = this.#refreshCommands().finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  async #refreshCommands() {
    do {
      this.#dirty = false;
      try {
        const reply = await this.#server.http.get("/command");
        const commands = openCodeCommands(reply, this.#open.clean, this.#open.drop);
        if (
          !this.closed &&
          commands &&
          JSON.stringify(commands) !== JSON.stringify(this.#commands)
        ) {
          this.#commands = commands;
          this.#server.http.report({ type: "commands", commands });
        }
      } catch (error) {
        if (error instanceof OpenCodeError && error.status === 401) return this.#fail(error);
        this.#open.drop("OpenCode could not list its commands");
      }
    } while (this.#dirty && !this.closed);
  }

  #context(turn: Turn) {
    if (!this.#capabilities.contextUsage || turn.stopping || turn.settling) return;
    if (turn.context) {
      turn.refresh = true;
      return;
    }
    turn.context = this.#readContext(turn).finally(() => {
      turn.context = undefined;
    });
  }

  async #readContext(turn: Turn) {
    do {
      turn.refresh = false;
      try {
        const reply = await this.#server.http.get(
          `/experimental/session/${this.#id}/context/usage`,
        );
        const data = fields(reply) ? reply.data : undefined;
        if (this.#turn !== turn || this.closed) return;
        if (!fields(data) || data.sessionID !== this.#id || !fields(data.window)) continue;
        const { throughSeq } = data;
        const { measured: used, limit } = data.window;
        if (
          typeof throughSeq !== "number" ||
          !Number.isSafeInteger(throughSeq) ||
          throughSeq <= this.#contextSeq ||
          typeof used !== "number" ||
          !Number.isSafeInteger(used) ||
          used < 0 ||
          typeof limit !== "number" ||
          !Number.isSafeInteger(limit) ||
          limit < 1
        )
          continue;
        this.#contextSeq = throughSeq;
        this.#open.report({ type: "context", used, limit });
      } catch (error) {
        if (error instanceof OpenCodeError && error.status === 401) return this.#fail(error);
        this.#open.drop("OpenCode could not report context usage");
      }
    } while (turn.refresh && !turn.stopping && !this.closed);
  }

  setModel(model: string | null, level: string | null) {
    const generation = ++this.#generation;
    this.#models.updated();
    const change = this.#switchModel(model, level, generation).finally(() => {
      this.#modelChanges.delete(change);
    });
    this.#modelChanges.add(change);
    return change;
  }

  async #switchModel(
    model: string | null,
    level: string | null,
    generation: number,
  ): Promise<ModelSwitch> {
    try {
      if (this.#preparing) await this.#preparing;
      if (!this.#id || this.closed) return { outcome: "failed", text: lostTouch };
      this.#images = await this.#models.apply(
        this.#id,
        model,
        level,
        () => !!this.#turn?.images,
        () => generation === this.#generation && !this.closed,
      );
      this.#promptModel = undefined;
      return { outcome: "switched" };
    } catch (error) {
      if (!this.closed && error instanceof ModelRefused)
        return {
          outcome: "refused",
          text: error.message,
          ...(error instanceof ModelUnlisted && { unlisted: true as const }),
        };
      this.#fail(error);
      return { outcome: "failed", text: lostTouch };
    }
  }

  async #waitForModel() {
    while (this.#modelChanges.size) await Promise.all(this.#modelChanges);
  }

  async #requireImages(turn: Turn) {
    await this.#waitForModel();
    if (this.#images === undefined) {
      const model = await this.#models.find(null, () => !this.closed && !turn.stopping);
      if (turn.stopping) return;
      this.#images ??= model?.images ?? false;
    }
    while (this.#modelChanges.size) await Promise.all(this.#modelChanges);
    if (!this.#images || this.closed)
      throw new OpenCodeError("The model this OpenCode session uses does not take images.");
    turn.images = true;
  }

  async #commandStatus(turn: Turn, path: string) {
    // The command route returns 204 both for local actions and for commands that enqueue a prompt.
    const { http } = this.#server;
    const inbox = await http.get(path + "/inbox");
    if (this.#turn !== turn || turn.phase !== "submitted") return;
    if (!fields(inbox) || !Array.isArray(inbox.data)) throw new OpenCodeError(lostTouch);
    const pending = (inbox.data as unknown[]).find(
      (row) =>
        fields(row) &&
        row.type === "user" &&
        row.sessionID === this.#id &&
        !turn.steering?.owns(row.id) &&
        fields(row.time) &&
        typeof row.time.created === "number" &&
        row.time.created >= (turn.submittedAt ?? 0),
    );
    if (fields(pending) && validId(pending.id)) {
      turn.id = pending.id;
      return this.#advance(turn, "enqueued");
    }
    const reply = await http.get(path);
    if (this.#turn !== turn || turn.phase !== "submitted") return;
    const data = fields(reply) ? reply.data : undefined;
    if (!fields(data) || data.id !== this.#id || !fields(data.time))
      throw new OpenCodeError(lostTouch);
    if (
      (typeof data.time.busy === "number" && data.time.busy >= (turn.submittedAt ?? 0)) ||
      (typeof data.time.idle === "number" && data.time.idle >= (turn.submittedAt ?? 0))
    ) {
      this.#recover(turn);
      return;
    }
    turn.mapping.end({ outcome: turn.stopping ? "interrupted" : "done" });
  }

  async #checkFolder(id: string, directory: unknown) {
    const { folder, movedFrom } = this.#open;
    if (directory === folder) return;
    if (typeof directory !== "string" || !isAbsolute(directory))
      throw new OpenCodeError("OpenCode could not read the session folder.");
    const real = await realpath(directory).catch(() => undefined);
    if (real && real === (await realpath(folder))) return;
    if (!movedFrom?.(directory, this.#open.copyOf?.reference))
      throw new OpenCodeError("OpenCode could not find the session in this folder.", 404);
    const { http } = this.#server;
    const path = "/session/" + id;
    try {
      await http.empty(path + "/move", { directory: folder });
      const reply = await http.get(path);
      const data = fields(reply) ? reply.data : undefined;
      if (
        fields(data) &&
        data.id === id &&
        fields(data.location) &&
        data.location.directory === folder
      )
        return;
    } catch (error) {
      if (error instanceof OpenCodeError && error.status === 401) throw error;
    }
    throw new OpenCodeError("OpenCode could not move the conversation. Try again.");
  }

  async #prepare(): Promise<void> {
    if (this.closed || this.#turn?.stopping) return;
    await this.#mcp.check(this.#server.http);
    if (this.closed || this.#turn?.stopping) return;
    if (this.#id) {
      await this.#replace(this.#mode);
      return this.#mcp.notify();
    }
    this.#mcp.notify();
    const { http } = this.#server;
    const { reference, copyOf, folder } = this.#open;
    const source = reference ?? copyOf?.reference;
    const saved = "/session/" + encodeURIComponent(source ?? "");
    const response =
      source === undefined
        ? await http
            .post("/session", {
              location: { directory: folder },
              ...(this.#open.initialTitle !== undefined && { title: this.#open.initialTitle }),
              permissions: await this.#rules(this.#mode),
            })
            .catch(modeError)
        : reference === undefined
          ? await http.post(
              saved + "/fork",
              copyOf?.upTo && "before" in copyOf.upTo ? { before: copyOf.upTo.before } : {},
            )
          : await http.get(saved);
    const data = fields(response) ? response.data : undefined;
    if (
      !fields(data) ||
      !validId(data.id) ||
      !data.id.startsWith("ses") ||
      (reference === undefined ? data.id === source : data.id !== reference) ||
      (data.agent !== undefined && typeof data.agent !== "string")
    ) {
      this.#open.drop("unexpected OpenCode reply for the session");
      throw new OpenCodeError("Whaleshark could not read OpenCode's session.");
    }
    if (source !== undefined)
      await this.#checkFolder(data.id, fields(data.location) ? data.location.directory : undefined);
    this.#id = data.id;
    if (reference === undefined) {
      if (!copyOf) this.#acceptTitle = this.#open.acceptTitle;
      this.#open.report({ type: "reference", reference: data.id });
    }
    if (reference !== undefined) await this.#replaceAll(data.id, this.#mode);
    else if (copyOf) await this.#replace(this.#mode);
    if (data.agent === "plan") await http.empty(`/session/${data.id}/agent`, { agent: "build" });
    if (source !== undefined && this.#capabilities.steer) await clearOpenCodeInbox(http, data.id);
    const { model, thinkingLevel } = this.#open;
    if (this.#capabilities.models && (model !== null || data.model !== undefined)) {
      const current = () => !this.closed && !this.#turn?.stopping;
      if (this.#open.onModelFallback) {
        const choice = await this.#models
          .resolve(model, thinkingLevel, () => false, current, true)
          .catch(() => {
            if (current()) this.#open.onModelFallback?.();
            else this.#id = undefined;
          });
        if (choice) {
          if (choice.missingLevel && current()) this.#open.onModelFallback(true);
          this.#images = choice.images;
          this.#promptModel = choice.model;
        }
      } else
        this.#images = await this.#models.apply(
          data.id,
          model,
          thinkingLevel,
          () => false,
          current,
        );
    }
    if (this.#capabilities.commands) await this.#readCommands();
  }

  async #settle(turn: Turn, event: Extract<AdapterEvent, { type: "turn-ended" }>) {
    turn.settling = true;
    this.#released = turn.requests?.release();
    try {
      if (!this.#closed && turn.steering) await turn.steering.stop();
      if (!this.#closed && turn.context) await turn.context;
    } catch (error) {
      this.#fail(error, turn);
      if (!turn.stopping) event = { type: "turn-ended", outcome: "failed", error: lostTouch };
    }
    if (this.#turn !== turn) return;
    if (
      !this.#closed &&
      !turn.pointRecorded &&
      (turn.phase === "enqueued" || turn.phase === "running")
    ) {
      const reply = await this.#server.http
        .get(`/session/${this.#id}/message/${turn.id}`)
        .catch(() => undefined);
      if (this.#turn !== turn) return;
      if (
        fields(reply) &&
        fields(reply.data) &&
        reply.data.type === (turn.manual ? "compaction" : "user") &&
        reply.data.id === turn.id &&
        (reply.data.sessionID === undefined || reply.data.sessionID === this.#id)
      )
        this.#recordPoint(turn);
    }
    if (turn.requests?.grantingFolder) {
      await this.#released;
      if (this.#turn !== turn) return;
    }
    if (this.#failure && !turn.stopping)
      event = { type: "turn-ended", outcome: "failed", error: this.#failure };
    const finish = () =>
      this.#approvals.finish(event.outcome === "done" && !turn.stopping && !this.closed);
    if (turn.requests?.grantingFolder) finish();
    else this.#released = this.#released?.then(finish);
    this.#turn = undefined;
    if (this.#settled) void this.#released?.then(this.#settled);
    this.#server.http.report(event);
  }

  #recordPoint(turn: Turn): void {
    if (turn.pointRecorded) return;
    turn.pointRecorded = true;
    turn.pendingCommand = false;
    this.#open.report({ type: "point", point: { before: turn.id } });
  }

  async startTurn(
    text: string | undefined,
    attachments: readonly AdapterAttachment[] = [],
    restartContext?: RestartContext,
  ): Promise<void> {
    if (this.#closed) throw new Error(lostTouch);
    this.#late = 0;
    const turn: Turn = {
      id: "msg_" + randomUUID().replaceAll("-", ""),
      phase: "preparing",
      stopping: false,
      manual: text === undefined,
      mapping: new OpenCodeTurn(
        {
          clean: this.#open.clean,
          log: this.#open.log,
          drop: (reason) => this.#drop(reason),
          report: (event) => {
            if (this.#turn !== turn) return;
            if (event.type === "turn-ended") return void this.#settle(turn, event);
            this.#server.http.report(event);
          },
        },
        text === undefined,
      ),
    };
    turn.requests = new OpenCodeRequests(
      this.#open,
      this.#server.http,
      turn.mapping,
      (error) => this.#fail(error, turn),
      () =>
        !this.#open.onlyTools &&
        !this.#switching &&
        (this.#mode === "ask" || this.#mode === "accept-edits")
          ? this.#approvals
          : undefined,
    );
    this.#turn = turn;
    try {
      if (this.#released) await this.#released;
      if (this.#switching) await this.#switching;
      if (this.closed) return;
      this.#preparing = Promise.resolve().then(() => this.#prepare());
      try {
        await this.#preparing;
      } finally {
        this.#preparing = undefined;
      }
      if (this.#switching) await this.#switching;
      if (this.#closed || this.#turn !== turn) return;
      if (turn.stopping) return turn.mapping.end({ outcome: "interrupted" });
      const { http } = this.#server;
      const path = "/session/" + this.#id;
      if (attachments.some((a) => a.kind === "image")) await this.#requireImages(turn);
      let config: unknown;
      let commands: AgentCommand[] | undefined;
      let command;
      const possibleCommand = text !== undefined && startsWithCommand(text);
      do {
        await this.#waitForModel();
        if (possibleCommand) while (this.#reading) await this.#reading;
        commands = this.#commands;
        command = text === undefined ? undefined : commandFor(text, commands);
        if (command) config = await http.get("/config");
        if (this.closed || turn.stopping) break;
      } while (
        this.#modelChanges.size ||
        (possibleCommand && (this.#reading || commands !== this.#commands))
      );
      if (command) {
        if (!Array.isArray(config))
          throw new OpenCodeError("OpenCode could not check the command settings.");
        for (const row of config as unknown[]) {
          if (!fields(row) || !fields(row.info) || !fields(row.info.commands)) continue;
          const entry = row.info.commands[command.name];
          if (fields(entry) && entry.agent === "plan")
            throw new OpenCodeError("This OpenCode command requires plan mode.");
        }
      }
      const body =
        text === undefined
          ? { id: turn.id }
          : openCodeInput(turn.id, text, attachments, command, false, restartContext);
      if (this.#promptModel) Object.assign(body, { model: this.#promptModel });
      if (this.#closed || this.#turn !== turn) return;
      if (turn.stopping) return turn.mapping.end({ outcome: "interrupted" });
      if (this.#applied.length && !this.#mcp.actions.length) {
        await this.#replace(this.#mode);
        if (this.closed || turn.stopping) return turn.mapping.end({ outcome: "interrupted" });
      }
      turn.phase = "submitted";
      turn.submittedAt = this.#clock.now();
      if (command) {
        turn.pendingCommand = true;
        await http.empty(path + "/command", body);
        turn.acknowledged = true;
        if (this.#turn !== turn) return;
        if (turn.stopping) this.#sendInterrupt(turn);
        if (turn.phase === "submitted") await this.#commandStatus(turn, path);
        return;
      }
      if (turn.manual) turn.mapping.compactions.apply("running");
      const answer = await http.post(path + (turn.manual ? "/compact" : "/prompt"), body);
      const data = fields(answer) ? answer.data : undefined;
      if (this.#turn !== turn) return;
      if (
        fields(data) &&
        data.id === turn.id &&
        data.type === (turn.manual ? "compaction" : "user") &&
        data.sessionID === this.#id
      ) {
        turn.acknowledged = true;
        this.#recordPoint(turn);
        if (turn.stopping) this.#sendInterrupt(turn);
      } else if (answer !== undefined) this.#open.drop("unexpected OpenCode reply to the prompt");
    } catch (error) {
      if (
        !this.#id &&
        (this.#open.reference ?? this.#open.copyOf) &&
        error instanceof OpenCodeError &&
        error.status === 404
      ) {
        this.#turn = undefined;
        this.#open.report({ type: "conversation-gone" });
        void this.close();
      } else {
        if (turn.phase === "preparing" && error instanceof ModeRefused)
          this.#open.report({ type: "mode-refused", mode: this.#mode, text: refusal });
        this.#fail(error, turn);
      }
    }
  }

  steer(key: string, text: string, attachments: readonly AdapterAttachment[]) {
    const turn = this.#turn;
    if (
      !turn ||
      !this.#id ||
      !this.#capabilities.steer ||
      turn.manual ||
      this.closed ||
      turn.stopping ||
      turn.settling ||
      turn.phase === "preparing"
    )
      return;
    turn.steering ??= new OpenCodeSteering(
      this.#server.http,
      this.#id,
      this.#open,
      () => this.#requireImages(turn),
      () => this.#reading,
      (value) => !!commandFor(value, this.#commands),
      (error) => this.#fail(error, turn),
    );
    turn.steering.add(key, text, attachments);
  }

  interrupt(): void {
    const turn = this.#turn;
    if (!turn || turn.stopping || this.#closed) return;
    turn.stopping = true;
    this.#models.updated();
    this.#mcp.interrupt();
    void turn.requests?.release();
    if (turn.acknowledged || turn.phase === "running" || turn.phase === "enqueued")
      this.#sendInterrupt(turn);
    void turn.steering?.stop().catch((error: unknown) => this.#fail(error, turn));
  }

  answer(key: string, answer: Answer) {
    if (!this.closed && !this.#turn?.stopping) this.#turn?.requests?.answer(key, answer);
  }

  #sendInterrupt(turn: Turn): void {
    if (turn.interruptSent) return;
    turn.interruptSent = true;
    void interrupt(this.#server.http, this.#id!)
      .then((answer) => {
        if (!fields(answer) || typeof answer.interrupted !== "boolean")
          this.#open.drop("unexpected OpenCode reply to interrupt");
      })
      .catch((error: unknown) => this.#fail(error, turn));
  }

  async #listen(stream: ReadableStream<Uint8Array>): Promise<void> {
    const { http } = this.#server;
    const retries = new Reconnects();
    let current: ReadableStream<Uint8Array> | undefined = stream;
    while (!this.#closed) {
      try {
        if (!current) {
          if (!retries.take(this.#clock.now())) return this.#fail(new OpenCodeError(lostTouch));
          this.#open.log(`Reconnecting to OpenCode for session ${this.#open.sessionId}`);
          current = await http.events();
          this.#models.updated();
          if (this.#id && this.#capabilities.commands) void this.#readCommands();
          const turn = this.#turn;
          if (turn && turn.phase !== "preparing") this.#recover(turn);
        }
        await readEvents(
          current,
          (text) => this.#event(text),
          (bytes) => {
            this.#open.rawLog(`OpenCode event over 16 MiB (${bytes} bytes)`);
            this.#open.drop(`OpenCode event over 16 MiB (${bytes} bytes)`);
          },
        );
      } catch (error) {
        if (current && !current.locked) await current.cancel().catch(() => {});
        if (error instanceof OpenCodeError && error.message !== lostTouch) return this.#fail(error);
      }
      this.#acceptTitle = undefined;
      current = undefined;
    }
  }

  #flush(turn: Turn, recovery: Recovery, replay: "steps" | "all" = "all"): void {
    this.#clock.clearTimeout(recovery.timer);
    this.#clock.clearTimeout(recovery.deadline);
    if (turn.recovery !== recovery || this.#turn !== turn) return;
    turn.recovery = undefined;
    if (recovery.terminal) recovery.buffered.push(recovery.terminal);
    for (const text of recovery.buffered) {
      if (this.#turn !== turn) break;
      this.#event(text, replay);
    }
  }

  #recover(turn: Turn): void {
    if (turn.recovery?.terminal) return;
    if (turn.recovery) this.#flush(turn, turn.recovery);
    if (turn !== this.#turn) return;
    const recovery: Recovery = { buffered: [], bytes: 0 };
    turn.mapping.compactions.beginRecovery();
    turn.recovery = recovery;
    recovery.deadline = this.#clock.setTimeout(() => {
      if (turn.recovery === recovery)
        this.#fail(
          new OpenCodeError("OpenCode did not return the conversation within 30 seconds."),
          turn,
        );
    }, requestMs);
    turn.recoverRequests = true;
    this.#recoverRequests(turn);
    void this.#rebuild(turn, recovery)
      .catch((error: unknown) => {
        if (turn.recovery === recovery || (error instanceof OpenCodeError && error.status === 401))
          this.#fail(error, turn);
      })
      .finally(() => this.#flush(turn, recovery));
  }

  #recoverRequests(turn: Turn) {
    if (!turn.recoverRequests || !this.#id || turn.phase === "submitted" || turn.stopping) return;
    turn.recoverRequests = false;
    void turn.requests
      ?.recover(this.#id, () => this.#turn === turn && !this.#closed && !turn.stopping)
      .catch((error: unknown) => this.#fail(error, turn));
  }

  async #rebuild(turn: Turn, recovery: Recovery): Promise<void> {
    const seen = new Set<string>();
    let interrupted = false;
    const messages: unknown[] = [];
    const budget = { remaining: maxEventBytes };
    let query = "order=desc&limit=200";
    while (messages.length < 1002) {
      const reply = await this.#server.http.get(`/session/${this.#id}/message?${query}`, budget);
      if (this.#turn !== turn || turn.recovery !== recovery) return;
      if (
        !fields(reply) ||
        !Array.isArray(reply.data) ||
        !reply.data.length ||
        reply.data.length > 200
      )
        break;
      const latest: unknown = reply.data[0];
      if (
        !messages.length &&
        (turn.phase === "enqueued" || turn.phase === "running") &&
        fields(latest) &&
        latest.type === "idle" &&
        latest.outcome === "interrupted" &&
        fields(latest.time) &&
        typeof latest.time.created === "number" &&
        turn.submittedAt !== undefined &&
        latest.time.created >= turn.submittedAt
      )
        interrupted = true;
      for (const message of reply.data) {
        if (fields(message) && message.sessionID !== undefined && message.sessionID !== this.#id)
          continue;
        if (
          turn.pendingCommand &&
          turn.phase === "submitted" &&
          fields(message) &&
          message.type === "user" &&
          validId(message.id) &&
          fields(message.time) &&
          typeof message.time.created === "number" &&
          message.time.created >= (turn.submittedAt ?? 0) &&
          !turn.steering?.owns(message.id)
        )
          turn.id = message.id;
        if (fields(message) && message.type === "user" && turn.steering?.owns(message.id)) {
          messages.push(message);
          continue;
        }
        if (
          fields(message) &&
          (message.type === "user" || (turn.manual && message.type === "compaction"))
        ) {
          if (message.id !== turn.id) {
            if (interrupted) turn.mapping.end({ outcome: "interrupted" });
            return;
          }
          if (!turn.manual || message.type === "compaction") this.#recordPoint(turn);
          this.#advance(turn, "running", fields(message.time) ? message.time.created : undefined);
          if (turn.manual) messages.push(message);
          messages.reverse();
          for (const row of messages)
            if (fields(row) && row.type === "user") turn.steering?.delivered(row.id);
          if (
            messages.some(
              (row) => fields(row) && (row.type === "compaction" || row.tokens !== undefined),
            )
          )
            this.#context(turn);
          const last = messages.at(-1);
          if (fields(last) && last.type === "idle" && recovery.buffered.length) {
            turn.mapping.rebuild(messages.slice(0, -1));
            this.#flush(turn, recovery, "steps");
            turn.mapping.rebuild([last]);
          } else turn.mapping.rebuild(messages);
          return;
        }
        messages.push(message);
      }
      const cursor = fields(reply.cursor) ? reply.cursor.next : undefined;
      if (interrupted && !cursor) return turn.mapping.end({ outcome: "interrupted" });
      if (typeof cursor !== "string" || cursor.length > 4096 || !cursor || seen.has(cursor)) break;
      seen.add(cursor);
      query = "cursor=" + encodeURIComponent(cursor) + "&limit=200";
    }
    this.#open.drop("unexpected OpenCode reply to the message list");
  }

  #type = "";
  #drop(reason: string): void {
    this.#open.rawLog("OpenCode dropped " + this.#type);
    this.#open.drop(reason);
  }

  #advance(turn: Turn, phase: "enqueued" | "running", created?: unknown) {
    if (typeof created === "number") turn.enqueuedAt ??= created;
    turn.phase = phase;
    this.#recoverRequests(turn);
    if (turn.stopping) this.#sendInterrupt(turn);
  }

  #replayedReply(id: unknown, created: unknown) {
    if (!validId(id) || typeof created !== "number") return false;
    if (this.#replyEvents.get(id) === created) return true;
    if (this.#replyEvents.size >= maxTurnRequests) {
      const oldest = this.#replyEvents.keys().next().value;
      if (oldest !== undefined) this.#replyEvents.delete(oldest);
    }
    this.#replyEvents.set(id, created);
    return false;
  }

  #event(text: string, replay?: "steps" | "all" | "live"): void {
    if (this.#closed) return;
    const { http } = this.#server;
    const value = http.parse(text);
    if (fields(value) && value.type === "session.renamed") {
      const { data } = value;
      if (
        !replay &&
        this.#acceptTitle &&
        fields(data) &&
        data.sessionID === this.#id &&
        typeof data.title === "string"
      ) {
        const title = this.#open.clean.cut(data.title);
        if (!title.trim() || placeholderTitle.test(title)) return;
        const accept = this.#acceptTitle;
        this.#acceptTitle = undefined;
        accept(title);
      }
      return;
    }
    if (fields(value) && value.type === "location.shutdown") {
      this.#models.event(value.type);
      this.#mcp.shutdown();
      if (this.#turn && !this.#turn.settling && !this.#turn.stopping) this.#mcp.notify();
      return;
    }
    if (!replay) {
      if (
        fields(value) &&
        (value.type === "session.step.failed" || value.type === "session.execution.failed")
      ) {
        const error = fields(value.data) ? value.data.error : undefined;
        let line = "OpenCode " + value.type;
        if (fields(error)) {
          if (typeof error.type === "string" && /^[a-zA-Z0-9_.-]{1,64}$/.test(error.type))
            line += " type=" + error.type;
          if (typeof error.status === "number" && Number.isFinite(error.status))
            line += " status=" + error.status;
        }
        this.#open.rawLog(line);
      } else if (
        http.sentFiles ||
        this.#open.reference !== undefined ||
        this.#open.copyOf !== undefined ||
        (fields(value) &&
          (value.type === "session.text.ended" ||
            value.type === "session.reasoning.ended" ||
            value.type === "session.step.ended"))
      )
        this.#open.rawLog(
          fields(value) && typeof value.type === "string" && /^[a-z.-]{1,64}$/.test(value.type)
            ? "OpenCode " + value.type
            : "OpenCode event",
        );
      else if (
        fields(value) &&
        (value.type === "form.replied" ||
          value.type === "session.created" ||
          value.type === "session.permissions" ||
          value.type === "session.inbox.enqueued")
      )
        this.#open.rawLog("OpenCode " + value.type);
      else if (
        fields(value) &&
        fields(value.data) &&
        typeof value.type === "string" &&
        value.type.endsWith(".delta")
      )
        this.#open.rawLog(
          JSON.stringify({ ...value, data: { ...value.data, delta: "[streamed]" } }),
        );
      else if (value !== undefined) this.#open.rawLog(JSON.stringify(value));
    }
    if (value === undefined) return;
    if (
      fields(value) &&
      (value.type === "command.updated" ||
        value.type === "model.updated" ||
        value.type === "plugin.updated")
    ) {
      if (fields(value.location) && value.location.directory !== this.#open.folder) return;
      if (value.type !== "command.updated") this.#models.event(value.type);
      else if (this.#id && this.#capabilities.commands) void this.#readCommands();
      return;
    }
    if (!fields(value) || typeof value.type !== "string" || !fields(value.data))
      return this.#open.drop("an invalid OpenCode event");
    const { type, data } = value;
    if (replay === "steps" && !type.startsWith("session.step.")) return;
    this.#type = /^[a-z.-]{1,64}$/.test(type) ? type : "unknown";
    if (
      type === "server.connected" ||
      type === "session.permissions" ||
      type === "session.model.selected"
    )
      return;
    if (
      type === "session.created" &&
      typeof data.parentID === "string" &&
      this.#id &&
      this.#loweredRules
    )
      return void this.#stopLateChild(this.#id, this.#loweredRules);
    const payload = type === "form.created" ? data.form : data;
    if (!fields(payload) || !this.#id || payload.sessionID !== this.#id)
      return this.#drop("an OpenCode event for another session");
    const turn = this.#turn;
    if (!turn) {
      this.#open.rawLog("OpenCode dropped " + this.#type);
      if (++this.#late === 1)
        this.#open.log(
          `OpenCode sent events after the turn ended for session ${this.#open.sessionId}`,
        );
      return;
    }
    if (type === "session.inbox.delivered" && turn.steering?.owns(data.inboxID))
      return turn.steering.delivered(data.inboxID);
    if (turn.settling) return;
    if (
      turn.enqueuedAt !== undefined &&
      typeof value.created === "number" &&
      value.created < turn.enqueuedAt
    )
      return;
    if (type === "session.inbox.delivered" && data.inboxID === turn.id) this.#recordPoint(turn);
    if (turn.phase === "submitted" || turn.phase === "enqueued") {
      if (
        turn.phase === "submitted" &&
        turn.pendingCommand &&
        type === "session.inbox.enqueued" &&
        fields(data.item) &&
        data.item.type === "user" &&
        validId(data.inboxID) &&
        !turn.steering?.owns(data.inboxID) &&
        (typeof value.created !== "number" || value.created >= (turn.submittedAt ?? 0))
      )
        turn.id = data.inboxID;
      if (type === "session.inbox.enqueued" && data.inboxID === turn.id)
        return this.#advance(turn, "enqueued", value.created);
      if (type === "session.inbox.delivered" && data.inboxID === turn.id)
        return this.#advance(turn, "running", value.created);
      if (type === "session.execution.started" && turn.phase === "enqueued")
        return this.#advance(turn, "running");
    }
    if (
      (turn.phase === "running" || turn.phase === "enqueued") &&
      [
        "permission.asked",
        "permission.replied",
        "form.created",
        "form.replied",
        "form.cancelled",
      ].includes(type)
    ) {
      if (
        type !== "permission.asked" &&
        type !== "form.created" &&
        this.#replayedReply(value.id, value.created)
      )
        return;
      return turn.requests?.event(type, payload, this.#id, turn.stopping);
    }
    if (turn.recovery && (!replay || replay === "live")) {
      const recovery = turn.recovery;
      if (
        type === "session.idle" ||
        type === "session.execution.succeeded" ||
        type === "session.execution.failed" ||
        (type === "session.execution.interrupted" && !turn.stopping)
      ) {
        recovery.terminal ??= text;
        return;
      }
      if (!recovery.live || !turn.mapping.continuesText(type, data)) {
        recovery.bytes += Buffer.byteLength(text);
        if (recovery.bytes <= maxEventBytes && type !== "session.execution.interrupted") {
          recovery.buffered.push(text);
          recovery.timer ??= this.#clock.setTimeout(() => {
            if (turn.recovery !== recovery || this.#turn !== turn || turn.phase !== "running")
              return;
            recovery.live = true;
            recovery.bytes = 0;
            for (const event of recovery.buffered.splice(0)) this.#event(event, "live");
          }, 1000);
          return;
        }
        this.#flush(turn, recovery);
        if (this.#turn !== turn) return;
      }
    }
    if (
      turn.phase !== "running" &&
      !(
        turn.phase === "enqueued" &&
        (type === "session.idle" || type === "session.execution.interrupted")
      )
    )
      return this.#drop("an OpenCode event before the turn");
    if (
      type.startsWith("session.compaction.") &&
      turn.manual &&
      data.inputID !== undefined &&
      data.inputID !== turn.id
    )
      return;
    if (
      type === "session.usage.updated" ||
      type === "session.step.ended" ||
      type === "session.compaction.ended"
    )
      this.#context(turn);
    turn.mapping.event(
      type,
      data,
      replay !== undefined,
      fields(value.durable) ? value.durable.seq : value.seq,
      value.created,
    );
  }

  #fail(error: unknown, turn = this.#turn): void {
    if (this.#closed) return;
    if (turn !== this.#turn && !(error instanceof OpenCodeError && error.status === 401)) return;
    this.#failure = error instanceof OpenCodeError ? error.message : lostTouch;
    this.#models.updated();
    this.#closed = true;
    void this.close();
  }

  #finishFailure(): void {
    if (this.#failure === undefined || !this.#turn) return;
    this.#turn.mapping.end(
      this.#turn.stopping
        ? { outcome: "interrupted" }
        : { outcome: "failed", error: this.#failure },
    );
  }

  exited(exit: ProcessExit): void {
    this.#approvals.clear();
    this.#mcp.close();
    this.#models.updated();
    this.#closed = true;
    this.#exited = true;
    if (this.#failure === lostTouch && !this.#processClosing) this.#failure = undefined;
    if (this.#turn?.manual && !this.#failure) this.#failure = lostTouch;
    this.#settled?.();
    this.#finishFailure();
    this.#turn?.mapping.usage.report();
    this.#turn = undefined;
    this.#server.http.report({ type: "exited", ...exit });
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  #waitSettled(): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = this.#clock.setTimeout(resolve, 1000);
      this.#settled = () => {
        this.#clock.clearTimeout(timer);
        resolve();
      };
    });
  }

  async #close(): Promise<void> {
    this.#approvals.clear();
    this.#mcp.close();
    if (this.#turn && !this.#closed && !this.#turn.stopping) {
      const waiting = this.#waitSettled();
      this.interrupt();
      await waiting;
    }
    if (this.#failure === lostTouch && !this.#exited) await this.#waitSettled();
    this.#models.updated();
    this.#closed = true;
    this.#server.http.close();
    this.#processClosing = !this.#server.process.exited;
    await this.#server.process.close();
    this.#finishFailure();
  }

  get closed(): boolean {
    return this.#closed || this.#closing !== undefined;
  }
}

type Connect = (
  signal: AbortSignal,
  onExit: (exit: ProcessExit) => void,
) => Promise<OpenCodeSession>;

class OpenCodeAdapterSession implements AdapterSession {
  readonly #open: AdapterOpenOptions;
  readonly #connect: Connect;
  #connection?: OpenCodeSession;
  #mode: PermissionMode;
  #starting?: { abort: AbortController; ready: Promise<OpenCodeSession> };
  #closing?: Promise<void>;

  readonly #mcp: OpenCodeMcp;
  constructor(open: AdapterOpenOptions, mcp: OpenCodeMcp, connect: Connect) {
    this.#mcp = mcp;
    this.#open = open;
    this.#connect = connect;
    this.#mode = open.mode;
  }

  get closing(): boolean {
    return this.#closing !== undefined || this.#connection?.closed === true;
  }

  async prepare(names: readonly string[]): Promise<void> {
    try {
      this.#connection = await this.#connect(
        this.#open.openingSignal ?? new AbortController().signal,
        (exit) => this.#connection?.exited(exit),
      );
      await this.#connection.prepare(names);
    } catch (error) {
      await this.close();
      throw new OnlyToolsError("OpenCode", error instanceof Error ? error.message : lostTouch);
    }
  }

  startTurn(
    text: string,
    attachments: readonly AdapterAttachment[],
    _messageStart = 0,
    restartContext?: RestartContext,
  ) {
    return this.#start(text, attachments, restartContext);
  }
  compact() {
    return this.#start(undefined, []);
  }
  async #start(
    text: string | undefined,
    attachments: readonly AdapterAttachment[],
    restartContext?: RestartContext,
  ): Promise<void> {
    if (this.#closing) throw new Error(lostTouch);
    if (!this.#connection) {
      const abort = new AbortController();
      const ready = this.#connect(abort.signal, (exit) => this.#connection?.exited(exit));
      this.#starting = { abort, ready };
      try {
        this.#connection = await ready;
        void this.#connection.setMode(this.#mode);
      } catch (error) {
        if (!abort.signal.aborted) throw error;
        if (!this.#closing) this.#open.report({ type: "turn-ended", outcome: "interrupted" });
        return;
      } finally {
        this.#starting = undefined;
      }
      if (this.#closing) return;
      if (abort.signal.aborted)
        return this.#open.report({ type: "turn-ended", outcome: "interrupted" });
    }
    return this.#connection.startTurn(text, attachments, restartContext);
  }

  interrupt(): void {
    this.#starting?.abort.abort();
    this.#connection?.interrupt();
  }

  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    this.#mcp.close();
    if (this.#starting) {
      this.#starting.abort.abort();
      await this.#starting.ready.catch(() => {});
    }
    await this.#connection?.close();
  }

  async setMode(mode: PermissionMode): Promise<ModeSwitch> {
    if (this.#closing) return { outcome: "failed", text: lostTouch };
    if (this.#connection) return this.#connection.setMode(mode);
    this.#mode = mode;
    return { outcome: "switched" };
  }
  async setModel(model: string | null, level: string | null): Promise<ModelSwitch> {
    if (this.#starting) await this.#starting.ready.catch(() => {});
    if (this.#closing || !this.#connection) return { outcome: "failed", text: lostTouch };
    return this.#connection.setModel(model, level);
  }
  answer(key: string, answer: Answer): void {
    this.#connection?.answer(key, answer);
  }
  steer(key: string, text: string, attachments: readonly AdapterAttachment[]) {
    this.#connection?.steer(key, text, attachments);
  }
}
