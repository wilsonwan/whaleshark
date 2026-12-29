import type { DatabaseSync } from "node:sqlite";
import { copyFileSync, constants } from "node:fs";
import { checkAdapterModes } from "./agent-modes.ts";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  acpAuthentication,
  acpCommand,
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
import { advertised } from "./acp-opening.ts";
import { modelOptions } from "./acp-models.ts";
import { registry, savedRegistry } from "./acp-registry.ts";
import { isObject } from "./acp-updates.ts";
import { acpAdapter, initializeParams, validateInitialize } from "./acp.ts";
import type { AgentAdapter, CheckOptions } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { findProgram, pathFolders } from "./agent-program.ts";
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
type Definition = z.output<typeof definition> & { [resume]?: boolean };
function refuse(text: string): never {
  throw new MethodError(errorCode.invalidParams, text);
}
function executable(command: string, env: AgentEnvironment) {
  return isAbsolute(command)
    ? findProgram(basename(command), [dirname(command)])
    : command.includes("/")
      ? undefined
      : findProgram(command, pathFolders(env.PATH));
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
      return { state: "ready", version: row.version ?? null };
    },
    async listModels(options, refresh) {
      if (refresh) {
        const copy = { ...row };
        await inspect(copy, options);
        options.signal.throwIfAborted();
        save(row, copy);
        base = create();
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
) {
  const run = { ...options, env: { ...row.defaults, ...options.env } };
  const file = program(row, run.env);
  const config = hooks(row);
  try {
    await isolatedAcp(
      config,
      run,
      systemSessionClock,
      async () => file,
      initializeParams(config),
      (reply) => validateInitialize(config, reply),
      {
        initialized: async (reply, ask, folder, facts) => {
          row[resume] = facts.load || facts.resume;
          if (authMethod === resume) return;
          row.images = facts.prompt.image;
          row.auth =
            isObject(reply) && Array.isArray(reply.authMethods)
              ? reply.authMethods
                  .flatMap((method: unknown) => {
                    if (!isObject(method) || method.type === "terminal") return [];
                    const option = acpAuthentication.safeParse(method).data;
                    return option &&
                      advertised(reply, option.id) &&
                      run.clean.line(option.id) === option.id
                      ? [{ ...option, name: run.clean.line(option.name) }]
                      : [];
                  })
                  .slice(0, 16)
              : [];
          if (authMethod) {
            if (!row.auth.some((item) => item.id === authMethod)) throw new Error("Unknown method");
            await ask("authenticate", { methodId: authMethod });
            return;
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
          row.signedOut = false;
          const state = modelOptions(result, run.clean, true);
          if (state) await inspectLevels(state, sessionId, ask, run.clean);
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
  } catch {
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
    this.#dir = dir;
    this.#file = join(dir, "custom-acp.json");
    this.#adapters = adapters;
    let saved: unknown;
    try {
      saved = readJsonFile(this.#file);
    } catch {
      saved = null;
    }
    if (saved === undefined) return;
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
  }
  #saveInspection = (row: Definition, copy: Definition) => {
    if (!this.#rows.includes(row)) return;
    this.#save(this.#rows.map((item) => (item === row ? copy : item)));
    const modelsChanged = !isDeepStrictEqual(modelChoices(row), modelChoices(copy));
    Object.assign(row, copy);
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
  describe(agent: Agent, env: string[]) {
    const row = this.#rows.find((entry) => entry.id === agent.id);
    if (!row) return agent;
    const variables = [...new Set([...Object.keys(row.defaults ?? {}), ...env])];
    return {
      ...agent,
      acp: { auth: row.auth, program: { command: row.command, args: row.args, variables } },
    };
  }
  async change(
    change: AcpChange,
    env: AgentEnvironment,
    variables: Variables,
    changed: (id: string) => void,
    ownName: (id: string) => string | undefined,
  ): Promise<AcpResult> {
    if (change.action === "registry") {
      const { entries, cached } = await registry(this.#dir);
      return {
        cached,
        entries: entries.flatMap((entry) => {
          const old = this.#rows.find((row) => row.key === entry.key);
          if (old && !newer(entry.version, old)) return [];
          return [{ ...entry, update: old?.id, missing: !executable(entry.command, env) }];
        }),
      };
    }
    if (this.#busy) refuse("Another change is in progress. Try again in a moment.");
    this.#busy = true;
    try {
      const old = this.#rows.find((row) =>
        "id" in change
          ? row.id === change.id
          : change.action === "install" && row.key === change.key,
      );
      if ("id" in change && !old) refuse("This agent has been removed.");
      if (change.action === "install" && change.update !== undefined && change.update !== old?.id)
        refuse("This agent has been removed.");
      const id = old?.id ?? "acp" + randomUUID().replaceAll("-", "");
      const rows = this.#rows.filter((row) => row.id !== id);
      let next: AgentAdapter | undefined;
      const saved: string[] = [];
      try {
        if (change.action !== "remove") {
          if (!old && this.#adapters.length >= maxAgents) refuse("Remove an agent first.");
          let row: Definition;
          if (change.action === "install") {
            const match = savedRegistry(this.#dir).find((entry) => entry.key === change.key);
            if (
              !match ||
              match.version !== change.version ||
              match.command !== change.command ||
              !isDeepStrictEqual(match.args, change.args) ||
              !isDeepStrictEqual(match.defaults, change.defaults) ||
              (old && !newer(change.version, old))
            )
              refuse("Open the list again to check the version.");
            row = definition.parse({ ...match, id });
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
            signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(120_000)]),
          };
          if (change.action === "signIn") await inspect(row, options, change.method);
          await inspect(row, options);
          if (change.action === "signIn" && row.signedOut)
            refuse(`Could not sign in with ${row.command}.`);
          next = adapter(row, this.#saveInspection);
          rows.push(row);
          this.#save(rows);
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
    } finally {
      this.#busy = false;
    }
  }
}
