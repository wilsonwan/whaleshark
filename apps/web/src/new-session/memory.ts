import { splitId } from "../sessions/whole-id";
import { draftFor, lastNewSession, newSessionKey } from "../composer/drafts";
import type { PermissionMode } from "../permissions/modes";
import type { Base, SessionSource } from "../sessions/data";
import { useSyncExternalStore } from "react";

export { newSessionKey };

export interface WorktreeChoice {
  source: SessionSource;
  machine: string;
  project: string | null;
  checked: boolean;
  fromDefault?: boolean;
  base: Base | null;
}

export interface NewSessionMemory {
  machine: string | null;
  picked?: { agent: string; mode: PermissionMode };
  pickedModel?: {
    fast?: boolean;
    agent: string;
    model: string | null;
    level: string | null;
    /** The model's name where it was picked. */
    name?: string;
  };
  /** The picked model came along from another connection, which may not offer it. */
  carried?: boolean;
  /** The picked mode came along from another connection, whose agent may not offer it. */
  carriedMode?: boolean;
  choice?: WorktreeChoice;
  creating: boolean;
  draft: string;
  /** The project last chosen, or of the session last opened. */
  project: string | null;
  agent: string | null;
  /** Whether the agent or model was picked for the session being prepared, not for an earlier one. */
  prepared: boolean;
  starting: boolean;
}

const empty: NewSessionMemory = {
  machine: null,
  picked: undefined,
  pickedModel: undefined,
  choice: undefined,
  creating: false,
  draft: "",
  project: null,
  agent: null,
  prepared: false,
  starting: false,
};

let memory = empty;
let returned = false;
const saved = new Map<string, NewSessionMemory>();

export function newMachine() {
  return memory.machine ?? (memory.project && splitId(memory.project)?.machine) ?? "local";
}

/** Once the connections are known, goes to the one with the unsent new session written last. */
export function returnToWritten(machines: readonly string[]) {
  if (returned || !machines.length) return;
  returned = true;
  if (memory.machine !== null || memory.project !== null) return;
  const last = lastNewSession(new Set(machines));
  if (last) remember(last.project ? { project: last.project } : { machine: last.machine });
}

export function useNewMachine() {
  return useSyncExternalStore(subscribe, newMachine, newMachine);
}

export function memoryFor(machine: string) {
  return machine === newMachine() ? memory : (saved.get(machine) ?? empty);
}

export function selectTarget(machine: string, project?: string, explicit = true) {
  const previous = newMachine();
  const next = memoryFor(machine);
  if (previous !== machine) {
    draftFor(newSessionKey, previous).dropUploads();
    saved.set(previous, memory);
  }
  saved.delete(machine);
  const moved = explicit && previous !== machine;
  const carryModel = moved && memory.prepared && memory.pickedModel;
  const carryMode = moved && memory.picked;
  remember({
    ...next,
    ...(carryModel && {
      agent: memory.agent,
      pickedModel: memory.pickedModel,
      prepared: true,
      carried: true,
    }),
    ...(carryMode && { picked: memory.picked, carriedMode: true }),
    machine: explicit ? machine : null,
    ...(project && { project, choice: next.choice?.project === project ? next.choice : undefined }),
  });
}

export function visitedProject(source: SessionSource, project: string) {
  const machine = source.machineId;
  if (!machine) return remember({ project });
  if (memory.machine === null && !memory.starting) return selectTarget(machine, project, false);
  if (machine === newMachine()) return remember({ project });
  const old = memoryFor(machine);
  saved.set(machine, {
    ...old,
    project,
    choice: old.choice?.project === project ? old.choice : undefined,
  });
}

export function forgetTarget(id: string, removed: boolean) {
  saved.delete(id);
  if (id !== newMachine()) return;
  if (removed && id !== "local") {
    const local = saved.get("local");
    saved.delete("local");
    remember(local ?? empty);
  } else remember({ ...empty, machine: id });
}
const listeners = new Set<() => void>();

export function getMemory(): NewSessionMemory {
  return memory;
}

export function remember(change: Partial<NewSessionMemory>) {
  const switched = change.project !== undefined && change.project !== memory.choice?.project;
  memory = {
    ...memory,
    ...(change.starting === false && { creating: false }),
    ...(switched && { choice: undefined }),
    ...change,
  };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMemory(): NewSessionMemory {
  return useSyncExternalStore(subscribe, getMemory, getMemory);
}

export function resetNewSession() {
  saved.clear();
  returned = false;
  remember(empty);
}
