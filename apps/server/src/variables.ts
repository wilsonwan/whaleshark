import { windowsFiles } from "./private-files.ts";
import {
  agentIdSchema,
  errorCode,
  type AgentPreference,
  type AgentVariable,
} from "@whaleshark/protocol";
import type { AgentEnvironment } from "./agent-environment.ts";
import { programs } from "./program.ts";
import { TextCleaner } from "./clean-text.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { Secrets, shortCredential } from "./mcp/secrets.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { Projects } from "./projects.ts";
import type { Settings } from "./settings.ts";

const kind = "env";
const fileOf = (name: string) => kind + "-" + name;
const isSecret = (row: AgentVariable) => "secret" in row;

export const shortSecretText = "A secret value needs at least four characters.";

/** What an agent starts with from one owner: its variables, and the secret values among them. */
export interface AgentVariableValues {
  env: Record<string, string>;
  secrets: string[];
}

/** Throws `MissingSecretError` when a listed secret has no readable value. */
export type AgentVariablesReader = (agent: string) => AgentVariableValues;

export interface AgentRunEnvironment {
  env: AgentEnvironment;
  /** The text with each secret value replaced by `[secret]`. */
  scrub: (text: string) => string;
  clean: TextCleaner;
}

/**
 * The inherited environment with the agent's variables over it. Throws `MissingSecretError` when
 * one of its secrets has no readable value.
 */
export function agentEnvironment(
  inherited: AgentEnvironment,
  agent: string,
  variables: AgentVariablesReader | undefined,
  project?: AgentVariableValues,
  system = programs,
): AgentRunEnvironment {
  const values = variables?.(agent);
  return withSecrets(system.environment(inherited, values?.env ?? {}, project?.env ?? {}), [
    ...(values?.secrets ?? []),
    ...(project?.secrets ?? []),
  ]);
}

function withSecrets(env: AgentEnvironment, secrets: readonly string[]): AgentRunEnvironment {
  const held = new GivenSecrets();
  held.addVariables(0, secrets);
  return { env, scrub: (text) => held.scrub(text), clean: new TextCleaner(held) };
}

export class MissingSecretError extends Error {
  /** `owner` names whose variable it is, such as "this agent" or "the folder api". */
  constructor(name: string, owner = "this agent") {
    super(
      `The secret environment variable ${name} of ${owner} is missing or cannot be read. Save its value again in Settings.`,
    );
  }
}

/**
 * The error with its message scrubbed, as a `MethodError` with the same code when it is one.
 * A `MissingSecretError` becomes an `agent_unavailable` refusal with its own message.
 */
export function scrubbedError(error: unknown, scrub: (text: string) => string): unknown {
  if (error instanceof MissingSecretError)
    return new MethodError(errorCode.agentUnavailable, error.message);
  if (!(error instanceof Error)) return error;
  const message = scrub(error.message);
  if (message === error.message) return error;
  return error instanceof MethodError ? new MethodError(error.code, message) : new Error(message);
}

/** Where one kind of owner, agents or projects, keeps its lists of variables. */
export interface VariableOwners {
  /** The folders under the data folder that hold one private folder of values per owner. */
  root: readonly string[];
  retired?: readonly string[];
  /** The error message when a folder or file is not private. It names no value. */
  refusal: string;
  /** Whether a folder under `root` is named like an owner, and so is the owners' to clean up. */
  isOwner: (folder: string) => boolean;
  /** Throws `not_found` when there is no such owner. */
  check: (owner: string) => void;
  rows: (owner: string) => readonly AgentVariable[];
  save: (owner: string, rows: AgentVariable[]) => void;
  all: () => Iterable<readonly [string, readonly AgentVariable[]]>;
  /** How the missing-secret message names the owner, such as "this agent". */
  describe: (owner: string) => string;
}

export function agentVariableOwners(settings: Pick<Settings, "values" | "update">): VariableOwners {
  return {
    root: ["agents", "secrets"],
    refusal: "Cannot use the private file of an agent's secret variable.",
    isOwner: (folder) => agentIdSchema.safeParse(folder).success,
    check: () => {},
    rows: (agent) => settings.values.agentPreferences?.[agent]?.env ?? [],
    save: (agent, rows) => {
      const agentPreferences = { ...settings.values.agentPreferences };
      const preference = withVariables(agentPreferences[agent] ?? {}, rows);
      if (Object.keys(preference).length) agentPreferences[agent] = preference;
      else delete agentPreferences[agent];
      settings.update("person", { agentPreferences });
    },
    all: () =>
      Object.entries(settings.values.agentPreferences ?? {}).map(
        ([agent, preference]) => [agent, preference.env ?? []] as const,
      ),
    describe: () => "this agent",
  };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function projectVariableOwners(
  projects: Pick<Projects, "get" | "list" | "setVariables">,
): VariableOwners {
  return {
    root: ["projects", "secrets"],
    retired: ["projects", "retired-secrets"],
    refusal: "Cannot use the private file of a folder's secret variable.",
    isOwner: (folder) => uuid.test(folder),
    check: (project) => {
      if (!projects.get(project) || !uuid.test(project))
        throw new MethodError(errorCode.notFound, `No folder has the id ${quote(project, 200)}`);
    },
    rows: (project) => projects.get(project)?.env ?? [],
    save: (project, rows) => void projects.setVariables(project, rows),
    all: () => projects.list().map((project) => [project.id, project.env] as const),
    describe: (project) => `the folder ${projects.get(project)?.name ?? project}`,
  };
}

function withVariables(preference: AgentPreference, rows: AgentVariable[]): AgentPreference {
  const { env: _, ...rest } = preference;
  return rows.length ? { ...rest, env: rows } : rest;
}

/** The variables of agents or of projects, with the values of secret ones in private files. */
export class Variables {
  #secrets: Secrets;
  #seen = new Map<string, string>();
  #owners: VariableOwners;

  constructor(options: {
    dataDir: string;
    uid: number | undefined;
    log: (line: string) => void;
    owners: VariableOwners;
  }) {
    this.#owners = options.owners;
    this.#secrets = new Secrets(options.dataDir, options.uid, options.log, options.owners);
  }

  retired(owner: string) {
    this.#owners.check(owner);
    return this.#secrets.retired(owner);
  }

  restore(owner: string, id: string) {
    const saved = this.retired(owner).find((row) => row.id === id);
    if (!saved) throw new MethodError(errorCode.notFound, "That saved secret is unavailable.");
    const rows = this.#owners.rows(owner);
    if (rows.some((row) => row.name === saved.name))
      throw new MethodError(errorCode.alreadyExists, "Withdraw the current variable first.");
    const undo = this.#secrets.restore(owner, id, saved.name);
    try {
      this.#owners.save(owner, [...rows, { name: saved.name, secret: true }]);
    } catch (error) {
      undo();
      throw error;
    }
  }

  /**
   * Saves a secret value and lists its name as secret, in place of a plain variable of that name.
   * A null value withdraws the variable. Retired folder values can be restored.
   */
  setSecret(owner: string, name: string, value: string | null, replace?: string) {
    if (windowsFiles())
      throw new MethodError(errorCode.unsupported, "Secret variables are unavailable on Windows.");
    this.#owners.check(owner);
    const rows = this.#owners.rows(owner);
    const at = rows.findIndex((row) => row.name === (replace ?? name));
    if (replace !== undefined) {
      if (value === null || at < 0 || isSecret(rows[at]!))
        throw new MethodError(
          errorCode.invalidParams,
          "The plain variable to replace is unavailable.",
        );
      if (rows.some((row) => row.name === name))
        throw new MethodError(errorCode.invalidParams, `${name} is already set.`);
    }
    const listed = at >= 0 && isSecret(rows[at]!);
    if (value === null) {
      if (listed)
        this.#owners.save(
          owner,
          rows.filter((row) => row.name !== name),
        );
      this.#secrets.set(owner, kind, name, null);
      return;
    }
    if (shortCredential(value)) throw new MethodError(errorCode.invalidParams, shortSecretText);
    this.#secrets.set(owner, kind, name, value);
    if (listed) return;
    const row: AgentVariable = { name, secret: true };
    try {
      this.#owners.save(owner, at < 0 ? [...rows, row] : rows.with(at, row));
    } catch (error) {
      this.#secrets.set(owner, kind, name, null);
      throw error;
    }
  }

  /** Every secret value of every owner that can be read. */
  allSecrets(): string[] {
    return [...this.#owners.all()].flatMap(([owner, rows]) =>
      rows.filter(isSecret).flatMap((row) => this.#secrets.value(owner, kind, row.name) ?? []),
    );
  }

  /** Throws `MissingSecretError` when a listed secret has no readable value. */
  values(owner: string, names?: readonly string[]): AgentVariableValues {
    const env: Record<string, string> = {};
    const secrets: string[] = [];
    for (const row of this.#owners.rows(owner)) {
      if (names && !names.includes(row.name)) continue;
      if ("value" in row) {
        env[row.name] = row.value;
        continue;
      }
      const value = this.#secrets.value(owner, kind, row.name);
      if (value === undefined) throw new MissingSecretError(row.name, this.#owners.describe(owner));
      env[row.name] = value;
      secrets.push(value);
    }
    return { env, secrets };
  }

  /** The owners whose list of variables changed since the last call. */
  changed(): string[] {
    const now = new Map(
      [...this.#owners.all()].map(([owner, rows]) => [owner, JSON.stringify(rows)]),
    );
    const before = this.#seen;
    this.#seen = now;
    return [...new Set([...before.keys(), ...now.keys()])].filter(
      (owner) => (before.get(owner) ?? "[]") !== (now.get(owner) ?? "[]"),
    );
  }

  checkRemoval(owner: string) {
    if (this.#owners.isOwner(owner)) this.#secrets.checkRemoval(owner);
  }

  /** Withdraws the saved values of an owner that is gone. */
  remove(owner: string) {
    if (!this.#owners.isOwner(owner)) return;
    this.#secrets.remove(owner);
  }

  /** Withdraws values no longer listed and removes the active folders of owners that are gone. */
  prune() {
    const kept = new Map(
      [...this.#owners.all()].map(([owner, rows]) => [
        owner,
        new Set(rows.filter(isSecret).map((row) => fileOf(row.name))),
      ]),
    );
    this.#secrets.retain(kept, this.#owners.isOwner);
  }
}
