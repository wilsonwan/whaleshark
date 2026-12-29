/** An agent on one computer, as the id of the computer and the id of the agent there. */
export type AgentPlace = readonly [machine: string, agent: string];

/** What this device keeps of the limit of the list. */
export interface Kept {
  projects: readonly string[];
  computers: readonly string[];
  agents: readonly {
    name: string;
    /** The agents that had the name when it was written. */
    of: readonly AgentPlace[];
  }[];
  waiting: boolean;
}

export const shownOnlyKey = "whaleshark.shown-only";

/** What this window read or wrote last. */
let own: string | null = null;

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown) => typeof value === "string";
const isListOf = (value: unknown, fits: (entry: unknown) => boolean) =>
  Array.isArray(value) && value.every(fits);
const isPlace = (value: unknown) => isListOf(value, isText) && (value as unknown[]).length === 2;

const isKept = (value: unknown): value is Kept =>
  isObject(value) &&
  isListOf(value.projects, isText) &&
  isListOf(value.computers, isText) &&
  isListOf(
    value.agents,
    (agent) => isObject(agent) && isText(agent.name) && isListOf(agent.of, isPlace),
  ) &&
  typeof value.waiting === "boolean";

/** Null when nothing is kept, and also when any part of it cannot be read. */
export function readKept(): Kept | null {
  own = null;
  try {
    own = localStorage.getItem(shownOnlyKey);
    const value: unknown = JSON.parse(own ?? "null");
    return isKept(value) ? value : null;
  } catch {
    return null;
  }
}

/** Null removes what is kept. When storage takes nothing, nothing changes there. */
export function writeKept(next: Kept | null) {
  const text = next && JSON.stringify(next);
  try {
    if (text === null) localStorage.removeItem(shownOnlyKey);
    else localStorage.setItem(shownOnlyKey, text);
    own = text;
  } catch {
    return;
  }
}

/** Writes only while no other window has written since this one did. */
export function updateKept(next: Kept | null) {
  if ((next && JSON.stringify(next)) === own) return;
  try {
    if (localStorage.getItem(shownOnlyKey) !== own) return;
  } catch {
    return;
  }
  writeKept(next);
}
