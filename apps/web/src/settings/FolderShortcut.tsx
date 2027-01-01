import type { Bindings } from "../saved-settings";
import { runnableCommands } from "@whaleshark/protocol";
import { useState } from "react";
import {
  allCommands,
  differentKeys,
  folderCommandId,
  isKept,
  keysInPlace,
  sameKeys,
  shortcutGroups,
  withKeys,
  withoutKeys,
  withUsualKeys,
} from "../commands";
import type { Project } from "../sessions";
import { Button } from "../ui/Button";
import { KeyCaps } from "../ui/KeyHint";
import { KeyQuestion, recordingMark } from "./ShortcutRow";
import { takenAway, whoHas } from "./key-questions";
import { tooMany, useRecordShortcut } from "./use-record-shortcut";

export interface ShortcutEdit {
  keys?: string | null;
  answer?: { how: "move" | "share"; from: string };
}

export function changeName(
  choices: Bindings,
  projects: readonly Project[] | undefined,
  project: Project,
  original: string,
  name?: string,
) {
  const old = folderCommandId(project.machine, original);
  const id = name && folderCommandId(project.machine, name);
  if (id === old) return choices;
  const shared =
    !projects?.some((row) => row.id === project.id) ||
    projects.some(
      (row) =>
        row.id !== project.id &&
        row.machine === project.machine &&
        runnableCommands(row).some((command) => command.name === original),
    );
  if (!id || keysInPlace(id, choices).length)
    return shared ? choices : withUsualKeys(choices, { id: old });
  const places = new Set(keysInPlace(old, choices).map(({ place }) => place));
  if (!places.size) return choices;
  const next: Record<string, Bindings[string]> = {};
  for (const [place, keys] of Object.entries(choices)) {
    if (shared || !places.has(place)) next[place] = keys;
    if (places.has(place)) next[id + place.slice(old.length)] = keys;
  }
  return next;
}

export function shortcutEdit(
  choices: Bindings,
  projects: readonly Project[] | undefined,
  project: Project,
  draft: ShortcutEdit & { name: string; original?: { name: string } },
) {
  const name = draft.name.trim();
  const original = draft.original?.name;
  const id = folderCommandId(project.machine, name);
  const renamed = original !== undefined && name !== "" && original !== name;
  const base = renamed ? changeName(choices, projects, project, original, name) : choices;
  const shortcuts = differentKeys(id, base);
  const command = { id, shortcuts };
  const current = shortcuts[0];
  const chosen = draft.keys;
  const keys =
    chosen && shortcuts.slice(1).some((one) => sameKeys(one, chosen)) ? undefined : chosen;
  let next = base;
  if (keys === null && current) next = withoutKeys(base, command, current);
  if (keys && (!current || !sameKeys(current, keys))) next = withKeys(base, command, keys, current);
  const taken = keys && next !== base ? whoHas(command, keys, base, next) : undefined;
  const from = JSON.stringify([id, taken?.holders.map((holder) => holder.id), taken?.control]);
  const how = draft.answer?.from === from && draft.answer.how;
  if (keys && taken && how === "move") next = takenAway(next, taken.holders, keys);
  const question = taken && keys && !how ? { ...taken, keys } : undefined;
  const full = !isKept(next);
  return {
    next,
    full,
    question,
    from,
    command,
    name,
    keys: keys === undefined ? current : keys,
    destination: renamed ? differentKeys(id, choices) : [],
    original,
  };
}

export function FolderShortcut({
  edit,
  disabled,
  change,
}: {
  edit: ReturnType<typeof shortcutEdit>;
  disabled: boolean;
  change: (value: ShortcutEdit) => void;
}) {
  const [recording, record] = useState(false);
  const [failure, fail] = useState<string>();
  const { command, keys, question, from, full, destination, original } = edit;
  const name = edit.name || "this command";
  function stop() {
    record(false);
    fail(undefined);
  }
  useRecordShortcut(
    recording && !disabled
      ? {
          command: {
            ...command,
            shortcuts: keys ? [keys, ...command.shortcuts.slice(1)] : command.shortcuts.slice(1),
          },
          name,
          at: keys ? 0 : command.shortcuts.length,
          stop,
          fail,
          change(value) {
            stop();
            if (value || keys) change({ keys: value });
          },
        }
      : undefined,
  );
  const rows = question
    ? shortcutGroups(allCommands(), "", "all").flatMap((group) => group.shortcuts)
    : [];
  return (
    <div className="flex w-full flex-col gap-1 text-small">
      <div className="flex flex-wrap items-center gap-2">
        Shortcut
        <Button
          type="button"
          size="small"
          aria-label="Shortcut"
          disabled={disabled}
          {...{ [recordingMark]: recording ? "" : undefined }}
          onBlur={stop}
          onClick={() => (recording ? stop() : record(true))}
        >
          {recording ? "Press keys…" : keys ? <KeyCaps keys={keys} /> : "None"}
        </Button>
        {recording && <span>Escape to cancel · Backspace to clear</span>}
      </div>
      <p className="text-muted">
        Folders on the same computer share shortcuts for commands with the same name.
      </p>
      {destination.length > 0 && (
        <p role="status">
          {name} already uses {destination.join(", ")}. The shortcuts for {original} won’t carry
          over. Changes here apply to every folder with {name}.
        </p>
      )}
      {failure && (
        <p role="alert" className="text-error">
          {failure}
        </p>
      )}
      {question && (
        <KeyQuestion
          question={question}
          name={name}
          nameOf={(id) => rows.find((row) => row.command.id === id)?.name ?? id}
          stop={() => change({})}
          use={(how) => change({ keys, answer: { how, from } })}
        />
      )}
      {full && !question && (
        <p role="alert" className="text-error">
          {tooMany}
        </p>
      )}
    </div>
  );
}
