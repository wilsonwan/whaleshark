/** Reads what an agent answered. Nothing is trusted: each value is checked before it is used. */

const maxIdLength = 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An id from the agent that is kept or handed back: a string of 1 to 1,024 characters. */
export function readId(value: unknown): string | undefined {
  return typeof value === "string" && value.length >= 1 && value.length <= maxIdLength
    ? value
    : undefined;
}

/** What the agent's `initialize` answer says it can do, as far as the adapter uses it. */
export interface AgentFacts {
  resume: boolean;
  load: boolean;
  close: boolean;
}

export interface Initialized {
  protocolVersion: unknown;
  facts: AgentFacts;
}

export function readInitialize(result: unknown): Initialized | undefined {
  if (!isRecord(result)) return undefined;
  const capabilities = isRecord(result.agentCapabilities) ? result.agentCapabilities : {};
  const session = isRecord(capabilities.sessionCapabilities)
    ? capabilities.sessionCapabilities
    : {};
  return {
    protocolVersion: result.protocolVersion,
    facts: {
      resume: isRecord(session.resume),
      load: capabilities.loadSession === true,
      close: isRecord(session.close),
    },
  };
}

/** The session id of a `session/new` answer. */
export function readSessionId(result: unknown): string | undefined {
  return isRecord(result) ? readId(result.sessionId) : undefined;
}

/** How the adapter selects the agent's mode for full access. */
export type ModeTarget =
  | { type: "config"; configId: string; value: string }
  | { type: "mode"; modeId: string };

export interface ModeChoice {
  target: ModeTarget;
  /** The agent is in the mode already. */
  current: boolean;
}

const namesPlanMode = (id: string, name: unknown) =>
  /\bplan(?:ning)?\b/iu.test(`${id} ${typeof name === "string" ? name : ""}`);

function offered(option: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(option.options)) return [];
  return option.options.flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    if (Array.isArray(entry.options)) return entry.options.filter(isRecord);
    return [entry];
  });
}

/**
 * How to select `base` in the agent's answer to `session/new`, `session/resume` or `session/load`:
 * through the select option of category `mode` that offers it, else through the agent's modes.
 * It never chooses a mode or a value that names plan mode.
 */
export function chooseMode(answer: unknown, base: string): ModeChoice | undefined {
  if (!isRecord(answer)) return undefined;
  if (Array.isArray(answer.configOptions)) {
    for (const option of answer.configOptions) {
      if (!isRecord(option) || option.type !== "select" || option.category !== "mode") continue;
      const configId = readId(option.id);
      const entry = offered(option).find((candidate) => candidate.value === base);
      if (configId === undefined || entry === undefined || namesPlanMode(base, entry.name))
        continue;
      return {
        target: { type: "config", configId, value: base },
        current: option.currentValue === base,
      };
    }
  }
  const modes = answer.modes;
  if (isRecord(modes) && Array.isArray(modes.availableModes)) {
    const entry = modes.availableModes.find((mode) => isRecord(mode) && mode.id === base);
    if (isRecord(entry) && !namesPlanMode(base, entry.name)) {
      return { target: { type: "mode", modeId: base }, current: modes.currentModeId === base };
    }
  }
  return undefined;
}
