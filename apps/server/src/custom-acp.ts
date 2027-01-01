import type { DatabaseSync } from "node:sqlite";
import { copyFileSync, constants } from "node:fs";
import { checkAdapterModes } from "./agent-modes.ts";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  acpAuthentication,
  acpCommand,
  acpDownloadsFeature,
  customAcpFeature,
  agentIdSchema,
  agentModelsSchema,
  errorCode,
  maxAgents,
  permissionModes,
  type AcpChange,
  type AcpResult,
  type Agent,
  type PermissionMode,
} from "@whaleshark/protocol";
import { z } from "zod";
import { chooseMode, readSessionId } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { inspectLevels, isolatedAcp } from "./acp-listing.ts";
import {
  confirmedMode,
  invalidChoice,
  legacyMode,
  methodsOffered,
  combinedChoices,
  mergedChoices,
  type ChoiceCheck,
  selections,
  type Offers,
} from "./acp-offers.ts";
import { SessionCommands } from "./agent-commands.ts";
import { acpCommands } from "./acp-input.ts";
import { modelOptions } from "./acp-models.ts";
import type { Call } from "./methods.ts";
import type { Transfers } from "./connection.ts";
import { AcpDownload, recoverDownloads } from "./acp-download.ts";
import { registry, savedRegistry, type Release } from "./acp-registry.ts";
import { isObject } from "./acp-updates.ts";
import { acpAdapter, initializeParams, validateInitialize } from "./acp.ts";
import type { AgentAdapter, CheckOptions } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { findOnPath, findProgram } from "./agent-program.ts";
import { bestEffort } from "./best-effort.ts";
import { compareVersions, parseVersion } from "./agent-versions.ts";
import { maxJsonFileBytes, readJsonFile, writeJsonFile } from "./dictation/json-file.ts";
import { copilotUsage } from "./copilot-usage.ts";
import { MethodError } from "./method-error.ts";
import { inTransaction } from "./session-store.ts";
import { systemSessionClock } from "./timeline.ts";
import { agentEnvironment, type Variables } from "./variables.ts";

const definition = acpCommand.extend({
  id: agentIdSchema,
  key: z.string().optional(),
  version: z.string().optional(),
  defaults: z.record(z.string(), z.string()).optional(),
  auth: z.array(acpAuthentication).max(16).default([]),
  models: agentModelsSchema.default([]),
  images: z.boolean().default(false),
  signedOut: z.boolean().default(false),
  modes: z.partialRecord(z.enum(permissionModes), z.string()).default({ auto: "initial" }),
});
const resume = Symbol("resume");
const discovery = Symbol("discovery");
const rebuild = Symbol("rebuild");
type Discovery = { defaults: Offers; unknown: boolean; targets: Map<string, Promise<Offers>> };
type Definition = z.output<typeof definition> & {
  [resume]?: boolean;
  [discovery]?: Discovery;
  [rebuild]?: () => void;
};
function refuse(text: string): never {
  throw new MethodError(errorCode.invalidParams, text);
}
function executable(command: string, env: AgentEnvironment) {
  return isAbsolute(command)
    ? findProgram(basename(command), [dirname(command)], env)
    : command.includes("/")
      ? undefined
      : findOnPath(command, env);
}
function program(row: Definition, env: AgentEnvironment) {
  const command = executable(row.command, env);
  if (!command) refuse(`Could not find ${row.command} on this computer.`);
  return { command, args: [] };
}
function hooks(row: Definition): AcpHooks {
  const initial = row.models.find((model) => model.default);
  return {
    custom: true,
    commands: true,
    id: row.id,
    name: row.name,
    program: { file: row.command },
    args: row.args,
    minimumVersion: "custom",
    readVersion: async () => parseVersion(row.version ?? "0.0.0"),
    modes: row.modes,
    models: !!row.models.length,
    defaults: initial && {
      model: initial.id,
      level: (id) => (id === initial.id ? initial.defaultThinkingLevel : undefined),
    },
    sessionModelDefaults: !!row.models.length,
    images: row.images,
    contextUsage: true,
    reportsCost: true,
    promptUsage(result, model) {
      if (!isObject(result) || !isObject(result.usage)) return;
      const { thoughtTokens, cachedReadTokens, cachedWriteTokens } = result.usage;
      return copilotUsage(
        {
          usage: {
            ...result.usage,
            thoughtTokens: thoughtTokens ?? 0,
            cachedReadTokens: cachedReadTokens ?? 0,
            cachedWriteTokens: cachedWriteTokens ?? 0,
          },
        },
        model,
      );
    },
  };
}
function adapter(row: Definition, save: (row: Definition, copy: Definition) => void): AgentAdapter {
  const create = () =>
    acpAdapter(hooks(row), {
      versions: { custom: [0, 0, 0] },
      locate: (env) => program(row, env),
    });
  let base = create();
  row[rebuild] = () => {
    base = create();
  };
  return {
    ...base,
    get canResumeInAnotherFolder() {
      return (
        row[resume] ??
        (async (options: CheckOptions) => {
          await inspect(row, options, resume);
          return row[resume] === true;
        })
      );
    },
    get permissionModes() {
      return base.permissionModes;
    },
    get usesInheritedModel() {
      return base.usesInheritedModel;
    },
    get sessionModelDefaults() {
      return base.sessionModelDefaults;
    },
    get capabilities() {
      return base.capabilities;
    },
    dynamicModels: true,
    async check({ env }) {
      if (!executable(row.command, env))
        return {
          state: "missing",
          version: null,
          message: `Could not find ${row.command} on this computer.`,
        };
      if (row.signedOut)
        return {
          state: "signed-out",
          version: row.version ?? null,
          message: "Sign in to start a session.",
        };
      return {
        state: "ready",
        version: row.version ?? null,
        ...((row[discovery]?.unknown ?? !!row.auth.length) && {
          signInUnknown: true as const,
          message: "The agent could not confirm whether you are signed in. You can still sign in.",
        }),
      };
    },
    async listModels(options, refresh) {
      if (refresh) {
        const copy = { ...row };
        await inspect(copy, options);
        options.signal.throwIfAborted();
        save(row, copy);

        if (copy.signedOut) refuse("Sign in to refresh models.");
      }
      return row.models;
    },
    cli: (options, reference) =>
      base.cli!({ ...options, env: { ...row.defaults, ...options.env } }, reference),
    open: (options) => base.open({ ...options, env: { ...row.defaults, ...options.env } }),
  };
}
async function inspect(
  row: Definition,
  options: CheckOptions,
  authMethod?: string | typeof resume,
  request?: {
    cwd?: string;
    model?: string | null;
    output?: (text: string) => void;
    validate?: ChoiceCheck;
    resolve?: (methods: ReturnType<typeof methodsOffered>) => void;
  },
) {
  const run = { ...options, env: { ...row.defaults, ...options.env } };
  const file = program(row, run.env);
  const config = hooks(row);
  const offers: Offers = { commands: [], known: false, auth: [], options: [] };
  const commands = new SessionCommands(() => false);
  let unknown = false;
  let session: string | undefined;
  let latest: unknown;
  let reportedMode: unknown;
  try {
    await isolatedAcp(
      config,
      run,
      systemSessionClock,
      async () => file,
      initializeParams(config),
      (reply) => validateInitialize(config, reply),
      {
        cwd: request?.cwd,
        stderr: (line) => {
          if (request?.output && line.includes("https://"))
            request.output(run.clean.line(line) + "\n");
        },
        onUpdate(params) {
          if (!isObject(params) || !isObject(params.update) || typeof params.sessionId !== "string")
            return;
          const update = params.update;
          if (update.sessionUpdate === "available_commands_update") {
            const list = acpCommands(config, update.availableCommands, () => {});
            if (list)
              commands.report(
                params.sessionId,
                list,
                () => {},
                (text) => run.clean.whole(text),
              );
          }
          if (update.sessionUpdate === "current_mode_update" && params.sessionId === session)
            reportedMode = update.currentModeId;
          if (update.sessionUpdate === "config_option_update" && params.sessionId === session)
            latest = update;
          if (
            request?.output &&
            isObject(update.content) &&
            typeof update.content.text === "string"
          )
            request.output(run.clean.whole(update.content.text) + "\n");
        },
        initialized: async (reply, ask, folder, facts) => {
          row[resume] = facts.load || facts.resume;
          if (authMethod === resume) return;
          row.images = facts.prompt.image;
          const methods = methodsOffered(reply, run.clean);
          offers.auth = methods.auth;
          row.auth = offers.auth
            .filter((item) => item.kind === "agent")
            .slice(0, 16)
            .map(({ id, name }) => ({ id, name }));
          if (request?.resolve) {
            request.resolve(methods);
            return;
          }
          if (authMethod) {
            if (!offers.auth.some((item) => item.kind === "agent" && item.id === authMethod))
              throw new Error("Unknown method");
            const answer = await ask("authenticate", { methodId: authMethod });
            if (isObject(answer) && typeof answer.url === "string")
              request?.output?.(run.clean.whole(answer.url) + "\n");
            return;
          }
          const caps = isObject(reply) ? reply.agentCapabilities : undefined;
          if (isObject(caps) && isObject(caps.auth) && isObject(caps.auth.status)) {
            const status = await ask("auth/status", {}).catch(() => null);
            if (isObject(status) && status.state === "unauthenticated") {
              row.signedOut = true;
              row.models = [];
              return;
            }
            unknown =
              !isObject(status) ||
              !["authenticated", "not_required"].includes(String(status.state));
          }
          let result: unknown;
          try {
            result = await ask("session/new", { cwd: folder, mcpServers: [] });
          } catch (error) {
            if (isObject(error) && error.code === -32000) {
              row.signedOut = true;
              row.models = [];
              return;
            }
            throw error;
          }
          const sessionId = readSessionId(result);
          if (!sessionId) throw new Error("Missing session");
          session = sessionId;
          row.signedOut = false;
          const state = modelOptions(result, run.clean, true);
          if (request?.model && state?.current?.id !== request.model) {
            if (!state?.models.some((item) => item.id === request.model))
              refuse("That model is no longer available.");
            if (state.modelId === null)
              await ask("session/set_model", { sessionId, modelId: request.model });
            else {
              result = await ask("session/set_config_option", {
                sessionId,
                configId: state.modelId,
                value: request.model,
              });
              if (modelOptions(result, run.clean)?.current?.id !== request.model)
                refuse("The agent refused that model.");
            }
          }
          const wait = request && !request.validate && !commands.get(sessionId).known ? 500 : 80;
          await new Promise<void>((resolve) => setTimeout(resolve, wait));
          offers.options = selections(latest ?? result, run.clean);
          Object.assign(offers, commands.get(sessionId));
          if (request?.validate) {
            const choices = combinedChoices(request.validate);
            let current = offers.options;
            for (const item of choices) {
              const error = invalidChoice(current, [item]);
              if (error) {
                if (request.validate.requested.some(({ id }) => id === item.id)) refuse(error);
                continue;
              }
              const option = current.find((entry) => entry.id === item.id)!;
              if (option.currentValue === item.value) continue;
              const failure = "The agent did not confirm " + option.name + ".";
              if (item.id === legacyMode) {
                reportedMode = undefined;
                const changed = await ask("session/set_mode", {
                  sessionId,
                  modeId: item.value,
                }).catch(() => refuse(failure));
                if (!confirmedMode(changed, item.value, reportedMode)) refuse(failure);
                current = current.map((row) =>
                  row.id === legacyMode ? { ...row, currentValue: item.value } : row,
                );
              } else {
                const changed = await ask("session/set_config_option", {
                  sessionId,
                  configId: item.id,
                  value: item.value,
                }).catch(() => refuse(failure));
                current = [
                  ...selections(changed, run.clean),
                  ...current.filter((row) => row.id === legacyMode),
                ];
                if (current.find((row) => row.id === item.id)?.currentValue !== item.value)
                  refuse(failure);
              }
            }
            offers.options = current;
            for (const item of mergedChoices(current, request.validate)) {
              const row = current.find((option) => option.id === item.id);
              if (row?.currentValue !== item.value)
                refuse("The agent did not confirm " + (row?.name ?? item.id) + ".");
            }
          }
          if (state && !request) await inspectLevels(state, sessionId, ask, run.clean);
          row.models =
            state?.models.filter(
              (model) =>
                run.clean.whole(model.id) === model.id &&
                model.thinkingLevels.every((level) => run.clean.whole(level.id) === level.id),
            ) ?? [];
          const modes: Partial<Record<PermissionMode, string>> = {};
          for (const mode of permissionModes) if (chooseMode(result, mode)) modes[mode] = mode;

          row.modes = Object.keys(modes).length ? modes : { auto: "initial" };
          if (facts.close) await ask("session/close", { sessionId });
          if (facts.sessionCapabilities.includes("delete"))
            await ask("session/delete", { sessionId });
        },
      },
    );
    if (authMethod !== resume) row[discovery] = { defaults: offers, unknown, targets: new Map() };
    return offers;
  } catch (error) {
    if (error instanceof MethodError) throw error;
    refuse(
      typeof authMethod === "string"
        ? `Could not sign in with ${row.command}.`
        : `Could not start ${row.command}. Check the command and its arguments.`,
    );
  }
}
function modelChoices(row: Definition) {
  return new Map(
    row.models.map(({ id, thinkingLevels }) => [
      id,
      new Set(thinkingLevels.map((level) => level.id)),
    ]),
  );
}
function newer(version: string, old: Definition) {
  return !!old.version && compareVersions(parseVersion(version)!, parseVersion(old.version)!) > 0;
}
export class CustomAcp {
  #db: DatabaseSync;
  #dir: string;
  #file: string;
  #rows: Definition[] = [];
  #adapters: AgentAdapter[];
  #busy = false;
  #reviewed = new WeakMap<Transfers, Release[]>();
  #pending?: { owner: Transfers; requestId: string; stop: AbortController };
  #backup = false;
  #stop = new AbortController();
  #inspected: (id: string, modelsChanged: boolean) => void;
  constructor(
    db: DatabaseSync,
    dir: string,
    adapters: AgentAdapter[],
    log: (line: string) => void,
    inspected: (id: string, modelsChanged: boolean) => void,
  ) {
    this.#inspected = inspected;
    this.#db = db;
    db.exec(
      `CREATE TABLE IF NOT EXISTS removed_acp (
        session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        id TEXT NOT NULL, name TEXT NOT NULL
      ) STRICT`,
    );
    db.exec(`CREATE TABLE IF NOT EXISTS acp_registry_programs (
      id TEXT NOT NULL, version TEXT NOT NULL, command TEXT NOT NULL, args TEXT NOT NULL,
      overridden INTEGER NOT NULL, PRIMARY KEY (id, version)
    ) STRICT`);
    this.#dir = dir;
    this.#file = join(dir, "custom-acp.json");
    this.#adapters = adapters;
    let saved: unknown;
    try {
      saved = readJsonFile(this.#file);
    } catch {
      saved = null;
    }
    if (saved === undefined) saved = [];
    if (!Array.isArray(saved)) {
      log("Could not read custom-acp.json. Skipping saved commands.");
      this.#backup = true;
      return;
    }
    const stored = definition.strict();
    for (const [index, value] of saved.entries()) {
      try {
        const row = stored.parse(value);
        if (
          adapters.length >= maxAgents ||
          adapters.some((item) => item.id === row.id) ||
          (row.version !== undefined && !parseVersion(row.version))
        )
          throw new Error();
        const next = adapter(row, this.#saveInspection);
        checkAdapterModes([next]);
        adapters.push(next);
        this.#rows.push(row);
      } catch {
        log(`Skipping unreadable entry ${index + 1} in custom-acp.json.`);
        this.#backup = true;
      }
    }
    if (!this.#backup)
      bestEffort(() =>
        recoverDownloads(dir, new Set(this.#rows.map((row) => dirname(row.command)))),
      );
  }
  disconnect(owner: Transfers) {
    if (this.#pending?.owner === owner) this.#pending.stop.abort();
    this.#reviewed.delete(owner);
  }
  #original(row: Definition) {
    if (!row.key || !row.version) return;
    const record = this.#db
      .prepare("SELECT command, args FROM acp_registry_programs WHERE id=? AND version=?")
      .get(row.id, row.version);
    if (!record) return;
    const args: unknown = JSON.parse(String(record.args));
    return acpCommand.omit({ name: true }).parse({ command: record.command, args });
  }
  #overridden(row: Definition) {
    return (
      !!row.version &&
      this.#db
        .prepare("SELECT overridden FROM acp_registry_programs WHERE id=? AND version=?")
        .get(row.id, row.version)?.overridden === 1
    );
  }
  #saveInspection = (row: Definition, copy: Definition) => {
    if (!this.#rows.includes(row)) return;
    this.#save(this.#rows.map((item) => (item === row ? copy : item)));
    const modelsChanged = !isDeepStrictEqual(modelChoices(row), modelChoices(copy));
    Object.assign(row, copy);
    row[rebuild]?.();
    this.#inspected(row.id, modelsChanged);
  };
  #save(rows: Definition[]) {
    if (Buffer.byteLength(JSON.stringify(rows)) > maxJsonFileBytes)
      refuse("The saved commands are too large.");
    if (this.#backup) {
      copyFileSync(this.#file, this.#file + "." + randomUUID() + ".bak", constants.COPYFILE_EXCL);
      this.#backup = false;
    }
    writeJsonFile(this.#file, rows);
  }
  close() {
    this.#stop.abort();
  }
  invalidate(agent?: string) {
    for (const row of this.#rows) if (!agent || row.id === agent) delete row[discovery];
  }
  #row(agent: string) {
    const row = this.#rows.find((item) => item.id === agent);
    if (!row) refuse("Choose an added agent.");
    return row;
  }
  async offers(
    agent: string,
    options: CheckOptions,
    key: string,
    cwd?: string,
    model?: string | null,
    validate?: ChoiceCheck,
    defaults?: () => Promise<CheckOptions>,
    saved?: ChoiceCheck["saved"],
  ) {
    const row = this.#row(agent);
    if (validate) return inspect({ ...row }, options, undefined, { cwd, model, validate });
    if (!row[discovery]) {
      const copy = { ...row };
      await inspect(copy, defaults ? await defaults() : options);
      this.#saveInspection(row, copy);
    }
    const cache = row[discovery]!;
    if ((!cwd && !model && !saved?.length) || row.signedOut) return cache.defaults;
    const found = cache.targets.get(key);
    if (found) return found;
    const pending = inspect({ ...row }, options, undefined, {
      cwd,
      model,
      validate: saved?.length ? { saved, requested: [] } : undefined,
    });
    if (cache.targets.size >= 100) cache.targets.delete(cache.targets.keys().next().value!);
    cache.targets.set(key, pending);
    try {
      return await pending;
    } catch (error) {
      if (cache.targets.get(key) === pending) cache.targets.delete(key);
      throw error;
    }
  }
  async setup(agent: string, id: string, options: CheckOptions) {
    const row = this.#row(agent);
    let methods: ReturnType<typeof methodsOffered> | undefined;
    await inspect({ ...row }, options, undefined, {
      resolve: (value) => {
        methods = value;
      },
    });
    const method = methods?.auth.find((item) => item.id === id);
    if (!method || method.kind === "environment") refuse("Choose an available sign-in method.");
    const extra = methods?.terminals.get(id);
    const env = { ...row.defaults, ...options.env, ...extra?.env };
    const file = program(row, env);
    return {
      command: file.command,
      args: [...row.args, ...(extra?.args ?? [])],
      env,
      authenticate: extra
        ? undefined
        : async (signal: AbortSignal, output: (text: string) => void) => {
            await inspect({ ...row }, { ...options, signal }, id, { output });
          },
      verify: async () => {
        const copy = { ...row };
        await inspect(copy, {
          ...options,
          signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(120000)]),
        });
        this.#saveInspection(row, copy);
        return !copy.signedOut && !copy[discovery]?.unknown;
      },
    };
  }
  has(id: string) {
    return this.#rows.some((row) => row.id === id);
  }
  removedName(id: string) {
    const row = this.#db.prepare("SELECT name FROM removed_acp WHERE id = ?").get(id);
    return row && String(row.name);
  }
  removed() {
    const rows = this.#db.prepare("SELECT DISTINCT id, name FROM removed_acp").all();
    return rows.length
      ? Object.fromEntries(rows.map(({ id, name }) => [String(id), String(name)]))
      : undefined;
  }
  describe(agent: Agent, env: string[], downloads: boolean) {
    const row = this.#rows.find((entry) => entry.id === agent.id);
    if (!row) return agent;
    const variables = [...new Set([...Object.keys(row.defaults ?? {}), ...env])];
    return {
      ...agent,
      acp: {
        ...(downloads &&
          row.key &&
          row.version && {
            registry: { key: row.key, version: row.version, overridden: this.#overridden(row) },
          }),
        auth: row.auth,
        program: { command: row.command, args: row.args, variables },
      },
    };
  }
  async change(
    change: AcpChange,
    call: Call,
    environment: () => Promise<AgentEnvironment>,
    variables: Variables,
    changed: (id: string) => void,
    ownName: (id: string) => string | undefined,
  ): Promise<AcpResult> {
    const downloads =
      call.features?.includes(customAcpFeature) && call.features.includes(acpDownloadsFeature);
    const owner = call.transfers;
    if (!downloads && ["download", "cancelDownload", "setProgram"].includes(change.action))
      refuse("Update both the app and the server to use downloadable agents.");
    if (change.action === "cancelDownload") {
      if (this.#pending?.owner === owner && this.#pending.requestId === change.requestId)
        this.#pending.stop.abort();
      return {};
    }
    if (change.action === "registry") {
      const env = await environment();
      const { entries, cached } = await registry(this.#dir, fetch, (rows) =>
        this.#reviewed.set(owner, rows),
      );
      return {
        cached,
        entries: entries.flatMap(({ download, docs, source, ...entry }) => {
          if (download && !downloads) return [];
          const old = this.#rows.find((row) => row.key === entry.key);
          if (old && (!newer(entry.version, old) || this.#overridden(old))) return [];
          return [
            {
              ...entry,
              ...(downloads && { download, docs, source }),
              update: old?.id,
              missing: !download && !executable(entry.command, env),
            },
          ];
        }),
      };
    }
    if (this.#busy) refuse("Another change is in progress. Try again in a moment.");
    this.#busy = true;
    const stop = new AbortController();
    if (change.action === "download") this.#pending = { owner, requestId: change.requestId, stop };
    const signal = AbortSignal.any([
      stop.signal,
      this.#stop.signal,
      AbortSignal.timeout(
        change.action === "download" ? 570_000 : change.action === "setProgram" ? 30_000 : 120_000,
      ),
    ]);
    let candidate: AcpDownload | undefined;
    let published = false;
    let checkRelease: (() => void) | undefined;
    try {
      const old = this.#rows.find((row) =>
        "id" in change
          ? row.id === change.id
          : (change.action === "install" || change.action === "download") && row.key === change.key,
      );
      if ("id" in change && !old) refuse("This agent has been removed.");
      if (
        (change.action === "install" || change.action === "download") &&
        (change.update !== undefined || change.action === "download") &&
        change.update !== old?.id
      )
        refuse("This agent has been removed.");
      const env = await environment();
      signal.throwIfAborted();
      const id = old?.id ?? "acp" + randomUUID().replaceAll("-", "");
      const rows = this.#rows.filter((row) => row.id !== id);
      let next: AgentAdapter | undefined;
      const saved: string[] = [];
      try {
        if (change.action !== "remove") {
          if (!old && this.#adapters.length >= maxAgents) refuse("Remove an agent first.");
          let row: Definition;
          if (change.action === "install" || change.action === "download") {
            if (old && this.#overridden(old))
              refuse("Switch back to the registry program before updating.");
            const release = () => {
              try {
                return savedRegistry(this.#dir).find((item) => item.entry.key === change.key);
              } catch {
                return undefined;
              }
            };
            const selected = release();
            const match = selected?.entry;
            if (!match || match.version !== change.version || (old && !newer(change.version, old)))
              refuse("Open the list again to check the version.");
            if (change.action === "download") {
              const reviewed = this.#reviewed
                .get(owner)
                ?.find((item) => item.entry.key === change.key);
              if (!selected?.archive || !isDeepStrictEqual(reviewed, selected))
                refuse("Open the list again to check this download.");
              checkRelease = () => {
                if (!isDeepStrictEqual(selected, release()))
                  refuse("The release changed. Open the list again.");
              };
              candidate = new AcpDownload(this.#dir);
              const requestId = change.requestId;
              const command = await candidate.prepare(match, selected.archive, signal, () => {
                if (z.uuid().safeParse(requestId).success)
                  call.sendEvent("agents.setupOutput", { run: requestId, text: "Checking…" });
              });
              checkRelease();
              row = definition.parse({ ...match, id, command });
            } else {
              if (
                match.download ||
                match.command !== change.command ||
                !isDeepStrictEqual(match.args, change.args) ||
                !isDeepStrictEqual(match.defaults, change.defaults)
              )
                refuse("Open the list again to check the version.");
              row = definition.parse({ ...match, id });
            }
          } else if (change.action === "setProgram") {
            if (!old?.key || !old.version) refuse("Choose a registry agent.");
            const original = this.#original(old) ?? { command: old.command, args: old.args };
            row = definition.parse({ ...old, ...(change.program ?? original) });
          } else if (change.action === "signIn") {
            row = { ...old! };
          } else {
            row = definition.parse({ ...change, id });
            for (const [name, value] of Object.entries(change.env)) {
              variables.setSecret(id, name, value);
              saved.push(name);
            }
          }
          const options = {
            ...agentEnvironment(env, id, (owner) => variables.values(owner)),
            signal,
          };
          if (change.action === "signIn") await inspect(row, options, change.method);
          await inspect(row, options);
          if (change.action === "signIn" && (row.signedOut || row[discovery]?.unknown))
            refuse(`Could not sign in with ${row.command}.`);
          signal.throwIfAborted();
          checkRelease?.();
          if (candidate) row.command = candidate.publish(row.command);
          next = adapter(row, this.#saveInspection);
          rows.push(row);
          if (change.action === "setProgram" && old?.version) {
            const version = old.version;
            inTransaction(this.#db, () => {
              this.#db
                .prepare(`INSERT INTO acp_registry_programs (id,version,command,args,overridden)
                 VALUES (?,?,?,?,?) ON CONFLICT(id,version) DO UPDATE SET overridden=excluded.overridden`)
                .run(
                  id,
                  version,
                  old.command,
                  JSON.stringify(old.args),
                  Number(change.program !== null),
                );
              this.#save(rows);
            });
          } else this.#save(rows);
          published = true;
        } else {
          variables.checkRemoval(id);
          inTransaction(this.#db, () => {
            this.#db
              .prepare(`INSERT OR REPLACE INTO removed_acp (session, id, name)
                SELECT id, agent, ? FROM sessions WHERE agent = ?`)
              .run(ownName(id) ?? old!.name, id);
            this.#save(rows);
          });
        }
      } catch (error) {
        for (const name of saved) variables.setSecret(id, name, null);
        throw error;
      }
      this.#rows = rows;
      if (old)
        this.#adapters.splice(
          this.#adapters.findIndex((a) => a.id === id),
          1,
        );
      if (next) this.#adapters.push(next);
      else bestEffort(() => variables.remove(id));
      changed(id);
      return { id };
    } catch (error) {
      if (stop.signal.aborted || this.#stop.signal.aborted) refuse("Download cancelled.");
      if (signal.aborted) refuse("The program took too long. Check the command and try again.");
      if (candidate && error instanceof MethodError && error.message.startsWith("Could not start "))
        refuse(
          "Could not start the downloaded program. Check that this release supports ACP on this computer.",
        );
      if (candidate && !(error instanceof MethodError))
        refuse("Could not download or unpack the program. Check the release and try again.");
      throw error;
    } finally {
      this.#pending = undefined;
      this.#busy = false;
      bestEffort(() => candidate?.finish(published));
    }
  }
}
