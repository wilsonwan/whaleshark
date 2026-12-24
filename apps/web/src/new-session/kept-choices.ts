import { permissionModes, type PermissionMode } from "@whaleshark/protocol";
import type { MachineSettings, Project } from "../sessions";

export interface PickedModel {
  fast?: boolean;
  agent: string;
  model: string | null;
  level: string | null;
  /** The model's name where it was picked. */
  name?: string;
}

/**
  Each choice comes with the default it was made over, and holds until that default changes. One made
  in a project that has its own start counts only there, and only over that start, which is `own`.
*/
export interface KeptChoices {
  model?: { pick: PickedModel; over: string; own?: string };
  mode?: { pick: PermissionMode; over: string; own?: string };
}

type ProjectStart = Pick<Project, "id" | "startAgent" | "startMode">;

export const ownAgent = (project: ProjectStart | undefined) =>
  project?.startAgent && JSON.stringify([project.id, project.startAgent]);

export const ownMode = (project: ProjectStart | undefined) =>
  project?.startMode && JSON.stringify([project.id, project.startMode]);

const readOwn = ({ own }: Record<string, unknown>) => (typeof own === "string" ? { own } : {});

const keyOf = (machine: string) => `whaleshark.newSession.${machine}`;

export function agentDefault(settings: MachineSettings | null | undefined, agent: string): string {
  const set = settings?.newSessionAgent;
  return JSON.stringify([
    set ? [set.agent, set.model, set.thinkingLevel, set.fast] : null,
    settings?.agentPreferences?.[agent]?.startWith ?? null,
  ]);
}

export function modeDefault(settings: MachineSettings | null | undefined): string {
  return settings?.defaultPermissionMode ?? "";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isTextOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

function readModel(value: unknown): KeptChoices["model"] {
  if (!isRecord(value) || !isRecord(value.pick) || typeof value.over !== "string") return undefined;
  const { agent, model, level, fast, name } = value.pick;
  if (typeof agent !== "string" || !isTextOrNull(model) || !isTextOrNull(level)) return undefined;
  return {
    over: value.over,
    ...readOwn(value),
    pick: {
      agent,
      model,
      level,
      ...(fast === true && { fast }),
      ...(typeof name === "string" && { name }),
    },
  };
}

function readMode(value: unknown): KeptChoices["mode"] {
  if (!isRecord(value) || typeof value.pick !== "string" || typeof value.over !== "string")
    return undefined;
  const pick = permissionModes.find((mode) => mode === value.pick);
  return pick && { pick, over: value.over, ...readOwn(value) };
}

/** What was last chosen for a new session on the computer, on this device. */
export function readKept(machine: string): KeptChoices {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(keyOf(machine)) ?? "null");
    return isRecord(value) ? { model: readModel(value.model), mode: readMode(value.mode) } : {};
  } catch {
    return {};
  }
}

export function writeKept(machine: string, kept: KeptChoices) {
  try {
    if (kept.model || kept.mode) localStorage.setItem(keyOf(machine), JSON.stringify(kept));
    else localStorage.removeItem(keyOf(machine));
  } catch {
    return;
  }
}

/** The choices whose default has not changed since. The same object when that is all of them. */
export function stillChosen(kept: KeptChoices, settings: MachineSettings): KeptChoices {
  const model =
    kept.model?.over === agentDefault(settings, kept.model?.pick.agent ?? "")
      ? kept.model
      : undefined;
  const mode = kept.mode?.over === modeDefault(settings) ? kept.mode : undefined;
  return model === kept.model && mode === kept.mode ? kept : { model, mode };
}
