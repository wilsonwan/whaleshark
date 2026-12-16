import {
  agentIdSchema,
  errorCode,
  type AgentPreference,
  type AgentVariable,
  type ParsedParams,
} from "@whaleshark/protocol";
import { Secrets, shortCredential } from "./mcp/secrets.ts";
import { MethodError } from "./method-error.ts";
import type { Settings } from "./settings.ts";

const kind = "env";
const fileOf = (name: string) => kind + "-" + name;
const isSecret = (row: AgentVariable) => "secret" in row;
const isAgentFolder = (name: string) => agentIdSchema.safeParse(name).success;

export const shortSecretText = "A secret value needs at least four characters.";

/** What an agent starts with: its variables, and the secret values among them. */
export interface AgentVariableValues {
  env: Record<string, string>;
  secrets: string[];
}

export class MissingSecretError extends Error {
  constructor(name: string) {
    super(
      `The secret environment variable ${name} of this agent is missing or cannot be read. Save its value again in Settings.`,
    );
  }
}

function withVariables(preference: AgentPreference, rows: AgentVariable[]): AgentPreference {
  const { env: _, ...rest } = preference;
  return rows.length ? { ...rest, env: rows } : rest;
}

export class AgentVariables {
  #secrets: Secrets;
  #settings: Pick<Settings, "values" | "update">;

  constructor(options: {
    dataDir: string;
    uid: number;
    log: (line: string) => void;
    settings: Pick<Settings, "values" | "update">;
  }) {
    this.#settings = options.settings;
    this.#secrets = new Secrets(options.dataDir, options.uid, options.log, {
      root: ["agents", "secrets"],
      refusal: "Cannot use the private file of an agent's secret variable.",
    });
  }

  #rows(agent: string) {
    return this.#settings.values.agentPreferences?.[agent]?.env ?? [];
  }

  #save(agent: string, rows: AgentVariable[]) {
    const preferences = this.#settings.values.agentPreferences ?? {};
    this.#settings.update("person", {
      agentPreferences: {
        ...preferences,
        [agent]: withVariables(preferences[agent] ?? {}, rows),
      },
    });
  }

  setSecret({ agent, name, value }: ParsedParams<"agents.setSecret">) {
    const rows = this.#rows(agent);
    const listed = rows.some((row) => row.name === name && isSecret(row));
    if (value === null) {
      if (listed)
        this.#save(
          agent,
          rows.filter((row) => row.name !== name),
        );
      this.#secrets.set(agent, kind, name, null);
      return;
    }
    if (shortCredential(value)) throw new MethodError(errorCode.invalidParams, shortSecretText);
    this.#secrets.set(agent, kind, name, value);
    if (listed) return;
    const row: AgentVariable = { name, secret: true };
    const at = rows.findIndex((entry) => entry.name === name);
    try {
      this.#save(agent, at < 0 ? [...rows, row] : rows.with(at, row));
    } catch (error) {
      this.#secrets.set(agent, kind, name, null);
      throw error;
    }
  }

  /** Throws `MissingSecretError` when a listed secret has no readable value. */
  values(agent: string): AgentVariableValues {
    const env: Record<string, string> = {};
    const secrets: string[] = [];
    for (const row of this.#rows(agent)) {
      if ("value" in row) {
        env[row.name] = row.value;
        continue;
      }
      const value = this.#secrets.value(agent, kind, row.name);
      if (value === undefined) throw new MissingSecretError(row.name);
      env[row.name] = value;
      secrets.push(value);
    }
    return { env, secrets };
  }

  /** Deletes saved values that no agent lists as secret any more. */
  prune() {
    const kept = new Map(
      Object.entries(this.#settings.values.agentPreferences ?? {}).map(([agent, preference]) => [
        agent,
        new Set((preference.env ?? []).filter(isSecret).map((row) => fileOf(row.name))),
      ]),
    );
    this.#secrets.retain(kept, isAgentFolder);
  }
}
