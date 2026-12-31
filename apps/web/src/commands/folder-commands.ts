import { folderCommandsFeature } from "@whaleshark/protocol";
import { currentView, getHistory } from "../history";
import { readSavedSetting } from "../saved-settings/store";
import { commandSource, hasFeature, type SessionSource } from "../sessions";
import { canCreate, folderCommandsOf, startTerminal, terminalFocus } from "../terminals";
import { differentKeys } from "./chosen-keys";
import { isCovered } from "./covered";
import { folderCommandId } from "./folder-id";
import type { AppCommand } from "./registry";

function currentCommands() {
  const source = commandSource();
  return source ? folderCommandsOf(source, source.getState(), currentView(getHistory())) : [];
}

function forFolder(id: string, title: string): AppCommand {
  function resolve() {
    if (!canCreate() || isCovered()) return;
    return currentCommands().find((item) => item.shortcutId === id)?.command;
  }
  return {
    id,
    title,
    get shortcuts() {
      return differentKeys(id, readSavedSetting("keyboard.shortcuts"));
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
  return currentCommands().map(({ shortcutId, command }) => forFolder(shortcutId, command.name));
}

export function folderCommands(source: SessionSource | null) {
  const state = source?.getState();
  const commands = new Map<string, AppCommand>();
  if (!source || !state) return [];
  for (const { machine, commands: rows } of state.projects) {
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
