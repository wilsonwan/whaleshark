import {
  splitId,
  type Base,
  type MachineSettings,
  type Project,
  type SessionSource,
} from "../sessions";
import { draftFor, lastNewSession, newSessionKey } from "../composer/drafts";
import type { PermissionMode } from "../permissions";
import {
  agentDefault,
  modeDefault,
  ownAgent,
  ownMode,
  readKept,
  stillChosen,
  writeKept,
  type KeptChoices,
  type PickedModel,
} from "./kept-choices";
import type { AgentChoice } from "./starting";
import { forgetRows } from "./start-rows";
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
  incoming?: { target: object; reserved: () => boolean; leave: () => void };
  machine: string | null;
  /** Whether the person chose the connection for the message being written. */
  named: boolean;
  /** What was last chosen on this computer for a new session there. */
  kept: KeptChoices;
  /** What came along with the message from another connection, which may not offer it here. */
  carried: { model?: PickedModel; mode?: PermissionMode };
  /** What was chosen for the message being written, which goes along to another connection. */
  prepared: {
    ultracode?: boolean;
    model?: boolean;
    mode?: boolean;
    models?: ReadonlyMap<string, AgentChoice>;
  };
  choice?: WorktreeChoice;
  creating: boolean;
  draft: string;
  /** The project last chosen, or of the session last opened. */
  project: string | null;
  starting: boolean;
}

const empty: NewSessionMemory = {
  incoming: undefined,
  machine: null,
  named: false,
  kept: {},
  carried: {},
  prepared: {},
  choice: undefined,
  creating: false,
  draft: "",
  project: null,
  starting: false,
};

const freshFor = (machine: string): NewSessionMemory => ({ ...empty, kept: readKept(machine) });

let memory = freshFor("local");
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
  if (last)
    remember({
      ...(last.project ? { project: last.project } : { machine: last.machine }),
      kept: readKept(last.machine),
    });
}

/** Goes to the only connection that can run agents, unless a new session is being written. */
export function chooseOnly(machines: readonly string[]) {
  const [only] = machines;
  if (machines.length !== 1 || only === newMachine() || writingNewSession()) return;
  selectTarget(only!);
}

export function useNewMachine() {
  return useSyncExternalStore(subscribe, newMachine, newMachine);
}

export function memoryFor(machine: string) {
  return machine === newMachine() ? memory : (saved.get(machine) ?? freshFor(machine));
}

/** Whether a new session is being written or started. */
export function writingNewSession(machine = newMachine()) {
  const { starting, draft, incoming } = memoryFor(machine);
  return !!incoming || starting || draft !== "" || draftFor(newSessionKey, machine).occupied;
}

export function selectTarget(machine: string, project?: string, explicit = true) {
  const previous = newMachine();
  const next = memoryFor(machine);
  const reserved = next.incoming?.reserved();
  if (project && !reserved) next.incoming?.leave();
  if (previous !== machine) {
    draftFor(newSessionKey, previous).dropUploads();
    saved.set(previous, memory);
  }
  saved.delete(machine);
  const moved = explicit && previous !== machine && !reserved;
  const { model, mode } = pickedIn(memory);
  const along = {
    ...((memory.prepared.model || memory.carried.model) && { model }),
    ...((memory.prepared.mode || memory.carried.mode) && { mode }),
  };
  remember({
    ...next,
    ...(moved && { carried: { ...next.carried, ...along } }),
    machine: explicit ? machine : null,
    ...(project &&
      !reserved && {
        project,
        incoming: undefined,
        choice: next.choice?.project === project ? next.choice : undefined,
      }),
  });
}

export function visitedProject(source: SessionSource, project: string) {
  const machine = source.machineId;
  if (
    writingNewSession(machine) ||
    source.getState()?.projects.some((row) => row.id === project && row.archived)
  )
    return;
  if (!machine) return remember({ project });
  if (memory.machine === null && !writingNewSession()) return selectTarget(machine, project, false);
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
  if (removed) {
    writeKept(id, {});
    forgetRows(id);
  }
  if (id !== newMachine()) return;
  if (removed && id !== "local") {
    const local = saved.get("local");
    saved.delete("local");
    remember(local ?? freshFor("local"));
  } else remember({ ...freshFor(id), machine: id });
}

/**
  What counts as chosen for a new session in a project: what came along, then what was kept. What was
  chosen for the message being written counts in every project, and anything else only where the
  project's own start is the one it was chosen over.
*/
export function pickedIn(
  { carried, kept, prepared }: Pick<NewSessionMemory, "carried" | "kept" | "prepared">,
  project?: Project,
) {
  const { model, mode } = kept;
  const keepsModel = prepared.model || model?.own === ownAgent(project);
  const keepsMode = prepared.mode || mode?.own === ownMode(project);
  return {
    model: carried.model ?? (keepsModel ? model?.pick : undefined),
    mode: carried.mode ?? (keepsMode ? mode?.pick : undefined),
  };
}

export function pickModel(
  pick: PickedModel,
  settings: MachineSettings | null | undefined,
  project?: Project,
) {
  const own = ownAgent(project);
  const kept = {
    ...memory.kept,
    model: { pick, over: agentDefault(settings, pick.agent), ...(own && { own }) },
  };
  writeKept(newMachine(), kept);
  remember({
    kept,
    carried: { ...memory.carried, model: undefined },
    prepared: {
      ...memory.prepared,
      model: true,
      models: new Map(memory.prepared.models).set(pick.agent, { ...pick, fast: !!pick.fast }),
    },
  });
}

export function pickMode(
  pick: PermissionMode,
  settings: MachineSettings | null | undefined,
  project?: Project,
) {
  const own = ownMode(project);
  const kept = {
    ...memory.kept,
    mode: { pick, over: modeDefault(settings), ...(own && { own }) },
  };
  writeKept(newMachine(), kept);
  remember({
    kept,
    carried: { ...memory.carried, mode: undefined },
    prepared: { ...memory.prepared, mode: true },
  });
}

/** Lets the defaults of a computer count again once they are no longer those chosen over. */
export function followDefaults(machine: string, settings: MachineSettings) {
  const { kept, prepared } = memoryFor(machine);
  const next = stillChosen(kept, settings);
  if (next === kept) return;
  writeKept(machine, next);
  const change = {
    kept: next,
    prepared: {
      ultracode: prepared.ultracode,
      model: prepared.model && !!next.model,
      mode: prepared.mode && !!next.mode,
    },
  };
  if (machine === newMachine()) remember(change);
  else if (saved.has(machine)) saved.set(machine, { ...memoryFor(machine), ...change });
}
const listeners = new Set<() => void>();

export function getMemory(): NewSessionMemory {
  return memory;
}

export function rememberFor(machine: string, change: Partial<NewSessionMemory>) {
  if (newMachine() === machine) return remember(change);
  saved.set(machine, { ...memoryFor(machine), ...change });
}

export function remember(change: Partial<NewSessionMemory>) {
  const choosing = change.project !== undefined && !("incoming" in change);
  if (choosing && memory.incoming?.reserved()) return;
  if (choosing) memory.incoming?.leave();
  const switched = change.project !== undefined && change.project !== memory.choice?.project;
  memory = {
    ...memory,
    ...(change.starting === false && { creating: false }),
    ...(switched && { choice: undefined }),
    ...(choosing && { incoming: undefined }),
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
  forgetRows();
  returned = false;
  remember(freshFor("local"));
}
