import { folderCommandsFeature, runnableCommands } from "@whaleshark/protocol";
import { currentView, getHistory, useHistory } from "../history";
import { readBindings, useBindings } from "../saved-settings";
import {
  commandSource,
  hasFeature,
  useSource,
  useSourceState,
  type SessionSource,
} from "../sessions";
import { canCreate, folderCommandsOf, startTerminal, terminalFocus } from "../terminals";
import { differentKeys } from "./chosen-keys";
import { isCovered } from "./covered";
import { folderCommandId } from "./folder-id";
import type { AppCommand } from "./registry";

function shortcutId({ machine, command }: ReturnType<typeof folderCommandsOf>[number]) {
  return folderCommandId(machine, command.name);
}

export function useFolderCommands() {
  const source = useSource();
  const state = useSourceState();
  const view = currentView(useHistory());
  const [choices] = useBindings();
  return folderCommandsOf(source, state, view).map((item) => ({
    ...item,
    shortcut: differentKeys(shortcutId(item), choices)[0],
  }));
}

function currentCommands() {
  const source = commandSource();
  return source ? folderCommandsOf(source, source.getState(), currentView(getHistory())) : [];
}

function forFolder(id: string, title: string): AppCommand {
  function resolve() {
    if (!canCreate() || isCovered()) return;
    return currentCommands().find((item) => shortcutId(item) === id)?.command;
  }
  return {
    id,
    title,
    get shortcuts() {
      return differentKeys(id, readBindings());
    },
    get shortcut() {
      return this.shortcuts[0];
    },
    available: () => !!resolve(),
    run() {
      const command = resolve();
      if (command) startTerminal(command);
    },
    focusAfter: terminalFocus,
  };
}

export function currentFolderCommands() {
  return currentCommands().map((item) => forFolder(shortcutId(item), item.command.name));
}

export function folderCommands(source: SessionSource | null) {
  const state = source?.getState();
  const commands = new Map<string, AppCommand>();
  if (!source || !state) return [];
  for (const project of state.projects) {
    const { machine } = project;
    const rows = runnableCommands(project);
    if (!rows?.length) continue;
    const target = source.forMachine?.(machine) ?? source;
    if (!hasFeature(target.getConnection(), folderCommandsFeature)) continue;
    const computer = state.machines.find((one) => one.id === machine);
    for (const { name } of rows) {
      const id = folderCommandId(machine, name);
      const title = state.machines.length > 1 ? name + " · " + (computer?.name ?? machine) : name;
      if (!commands.has(id)) commands.set(id, forFolder(id, title));
    }
  }
  return [...commands.values()];
}
