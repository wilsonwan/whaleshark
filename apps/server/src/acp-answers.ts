const maxIdLength = 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Gives undefined for anything but a string of 1 to 1,024 characters. */
export function readId(value: unknown): string | undefined {
  return typeof value === "string" && value.length >= 1 && value.length <= maxIdLength
    ? value
    : undefined;
}

const maxCapabilityNames = 64;

export interface AgentFacts {
  resume: boolean;
  load: boolean;
  close: boolean;
  prompt: { image: boolean; audio: boolean; embeddedContext: boolean };
  mcp: { http: boolean; sse: boolean };
  sessionCapabilities: readonly string[];
}

export const noFacts: AgentFacts = {
  resume: false,
  load: false,
  close: false,
  prompt: { image: false, audio: false, embeddedContext: false },
  mcp: { http: false, sse: false },
  sessionCapabilities: [],
};

export interface Initialized {
  protocolVersion: unknown;
  facts: AgentFacts;
}

export function readInitialize(result: unknown): Initialized | undefined {
  if (!isRecord(result)) return undefined;
  const capabilities = isRecord(result.agentCapabilities) ? result.agentCapabilities : {};
  const part = (value: unknown) => (isRecord(value) ? value : {});
  const session = part(capabilities.sessionCapabilities);
  const prompt = part(capabilities.promptCapabilities);
  const mcp = part(capabilities.mcpCapabilities);
  return {
    protocolVersion: result.protocolVersion,
    facts: {
      resume: isRecord(session.resume),
      load: capabilities.loadSession === true,
      close: isRecord(session.close),
      prompt: {
        image: prompt.image === true,
        audio: prompt.audio === true,
        embeddedContext: prompt.embeddedContext === true,
      },
      mcp: { http: mcp.http === true, sse: mcp.sse === true },
      sessionCapabilities: Object.keys(session)
        .filter((name) => isRecord(session[name]) && readId(name) !== undefined)
        .slice(0, maxCapabilityNames),
    },
  };
}

export function readSessionId(result: unknown): string | undefined {
  return isRecord(result) ? readId(result.sessionId) : undefined;
}

export type ModeTarget =
  | { type: "config"; configId: string; value: string }
  | { type: "mode"; modeId: string };

export interface ModeChoice {
  target: ModeTarget;
  current: boolean;
}

const excludedMode = (id: string, name: unknown) =>
  /\b(?:plan(?:ning)?|autopilot)\b/iu.test(`${id} ${typeof name === "string" ? name : ""}`);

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
 * It never chooses a mode or a value that names plan mode or autopilot.
 */
export function chooseMode(answer: unknown, base: string): ModeChoice | undefined {
  if (!isRecord(answer) || !readId(base)) return undefined;
  let choice: ModeChoice | undefined;
  if (Array.isArray(answer.configOptions)) {
    for (const option of answer.configOptions) {
      if (!isRecord(option) || option.type !== "select" || option.category !== "mode") continue;
      const configId = readId(option.id);
      for (const entry of offered(option)) {
        if (entry.value !== base) continue;
        if (choice || excludedMode(base, entry.name)) return undefined;
        if (configId)
          choice = {
            target: { type: "config", configId, value: base },
            current: option.currentValue === base,
          };
      }
    }
  }
  const modes = answer.modes;
  if (isRecord(modes) && Array.isArray(modes.availableModes)) {
    const matches: unknown[] = modes.availableModes.filter(
      (mode) => isRecord(mode) && mode.id === base,
    );
    const [entry] = matches;
    if (matches.length > 1 || (isRecord(entry) && excludedMode(base, entry.name))) return undefined;
    if (entry)
      choice ??= { target: { type: "mode", modeId: base }, current: modes.currentModeId === base };
  }
  return choice;
}
