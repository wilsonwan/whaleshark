import { Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type AppCommand,
  commands,
  freePlace,
  isKept,
  type KeyChoices,
  overlap,
  recordedKeys,
  refusal,
  sameKeys,
  shortcutGroups,
  withKeys,
  withoutKeys,
  withUsualKeys,
} from "../commands";
import { useSavedSetting } from "../saved-settings";
import { useOverlays } from "../shell";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { KeyCaps } from "../ui/KeyHint";
import { Select as SearchSelect } from "../ui/SearchSelect";
import { takenAway, type Taken, whoHas } from "./key-questions";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";
import { keyButtonMark, recordingButton, ShortcutRow } from "./ShortcutRow";

interface Edit {
  id: string;
  /** The place among the keys of the command that changes. */
  at: number;
  isRecording?: boolean;
  failure?: string;
  /** What is to be saved once it is said whose the keys are to be. */
  question?: Taken & { keys: string; next: KeyChoices };
}

const tooMany = "Too many shortcuts were changed. Reset one of them first.";

export function ShortcutsPage() {
  const [choices, save] = useSavedSetting("keyboard.shortcuts");
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<Edit>();
  const [beforeReset, setBeforeReset] = useState<KeyChoices>();
  const { setting } = useOverlays();
  const [found, setFound] = useState(setting);
  if (setting !== found) {
    setFound(setting);
    if (setting) setQuery("");
  }
  useEffect(
    () => () => {
      setQuery("");
      setEdit(undefined);
      setBeforeReset(undefined);
    },
    [],
  );

  const page = useRef<HTMLDivElement>(null);
  const changed = useRef<Pick<Edit, "id" | "at">>(undefined);
  const added = useRef(false);
  useLayoutEffect(() => {
    const was = changed.current;
    changed.current = undefined;
    if (was && document.activeElement === document.body) {
      const mark = `[${keyButtonMark}="${was.id}"]`;
      const buttons = [...(page.current?.querySelectorAll<HTMLElement>(mark) ?? [])];
      (buttons[was.at] ?? buttons.at(-1))?.focus();
    }
    if (added.current) recordingButton()?.scrollIntoView?.({ block: "center" });
    added.current = false;
  });

  const all = shortcutGroups(commands, "", "all");
  const rows = all.flatMap((group) => group.shortcuts);
  const nameOf = (id: string) => rows.find(({ command }) => command.id === id)?.name ?? id;
  const shown = useMemo(
    () =>
      new Set(
        shortcutGroups(commands, query, "all").flatMap((group) =>
          group.shortcuts.map(({ command }) => command.id),
        ),
      ),
    [query],
  );
  const groups = all
    .map((group) => ({
      ...group,
      shortcuts: group.shortcuts.filter(({ command }) => shown.has(command.id)),
    }))
    .filter((group) => group.shortcuts.length > 0);

  function keep(id: string, at: number, next: KeyChoices) {
    changed.current = { id, at };
    if (!isKept(next)) return setEdit({ id, at, failure: tooMany });
    save(next);
    setBeforeReset(undefined);
    setEdit(undefined);
  }
  function offer(command: AppCommand, at: number, keys: string, next: KeyChoices) {
    const taken = whoHas(command, keys, choices, next);
    if (taken) setEdit({ id: command.id, at, question: { ...taken, keys, next } });
    else keep(command.id, at, next);
  }
  function answer({ id, at, question }: Edit, how: "move" | "share") {
    if (!question) return;
    const { holders, keys, next } = question;
    keep(id, at, how === "move" ? takenAway(next, holders, keys) : next);
  }
  function reset(command: AppCommand) {
    const { normalShortcut: usual, shortcuts } = command;
    const next = withUsualKeys(choices, command);
    if (usual && !shortcuts.some((keys) => sameKeys(keys, usual))) offer(command, 0, usual, next);
    else keep(command.id, 0, next);
  }

  useLayoutEffect(() => {
    const command = commands.find(({ id }) => id === edit?.id);
    if (!edit?.isRecording || !command) return;
    const { id, at } = edit;
    const { normalShortcut, shortcuts } = command;
    const current = shortcuts[at];
    const inUse = commands.flatMap((other) => (overlap(id, other.id) ? other.shortcuts : []));
    if (normalShortcut) inUse.push(normalShortcut);
    function record(event: KeyboardEvent) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || event.isComposing) return;
      if (event.key === "Escape") return stop({ id, at });
      const keys = recordedKeys(event, inUse);
      if (!keys) return;
      if (keys === "Backspace")
        return current ? keep(id, at, withoutKeys(choices, command!, current)) : stop({ id, at });
      if (current && sameKeys(current, keys)) return stop({ id, at });
      const failure =
        refusal(keys, event) ??
        (shortcuts.some((own) => sameKeys(own, keys)) && `${nameOf(id)} has ${keys} already.`);
      if (failure) setEdit({ id, at, isRecording: true, failure });
      else offer(command!, at, keys, withKeys(choices, command!, keys, current));
    }
    window.addEventListener("keydown", record, true);
    return () => window.removeEventListener("keydown", record, true);
  });
  function stop({ id, at }: Pick<Edit, "id" | "at">) {
    changed.current = { id, at };
    setEdit(undefined);
  }

  const canUndo = beforeReset !== undefined && Object.keys(choices).length === 0;
  const resetAll = (
    <Button
      variant="quiet"
      size="small"
      onClick={() => {
        setEdit(undefined);
        setBeforeReset(canUndo ? undefined : choices);
        save(canUndo ? beforeReset : {});
      }}
    >
      {canUndo ? "Undo" : "Reset all"}
    </Button>
  );
  return (
    <div ref={page}>
      <SettingsPageBody>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            aria-label="Search shortcuts"
            placeholder="Search shortcuts"
            className="min-w-56 flex-1"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key !== "Escape" || !query) return;
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }}
          />
          <SearchSelect
            wide
            aria-label="Add shortcut"
            placeholder="Add shortcut"
            className="w-auto!"
            icon={<Plus />}
            value={null}
            items={rows.map(({ name, command }) => ({
              value: command.id,
              label: name,
              disabled: freePlace(command, choices) === undefined,
              end: (
                <span className="flex shrink-0 flex-wrap justify-end gap-x-2 gap-y-1">
                  {command.shortcuts.map((keys) => (
                    <KeyCaps key={keys} keys={keys} />
                  ))}
                </span>
              ),
            }))}
            finalFocus={() => recordingButton() ?? true}
            onValueChange={(id) => {
              const command = commands.find((each) => each.id === id);
              if (!command) return;
              added.current = true;
              setQuery("");
              setEdit({ id, at: command.shortcuts.length, isRecording: true });
            }}
          />
        </div>
        {!groups.length && (
          <p role="status" className="text-muted">
            No shortcut matches “{query.trim()}”.
          </p>
        )}
        {groups.map((group, index) => (
          <SettingsGroup
            key={group.name}
            title={group.name}
            caption={index === 0 && !edit && "Choose a shortcut to change it"}
            actions={index === 0 && (canUndo || Object.keys(choices).length > 0) && resetAll}
          >
            {group.shortcuts.map((shortcut) => {
              const { command } = shortcut;
              const { id } = command;
              const own = edit?.id === id ? edit : undefined;
              return (
                <ShortcutRow
                  key={id}
                  shortcut={shortcut}
                  nameOf={nameOf}
                  recording={own?.isRecording ? own.at : undefined}
                  question={own?.question}
                  failure={own?.failure}
                  canAdd={freePlace(command, choices) !== undefined}
                  canReset={isChanged(command, choices)}
                  acts={{
                    record: (at) => setEdit({ id, at, isRecording: true }),
                    stop: () => own && stop(own),
                    leave: () => setEdit(undefined),
                    remove: (keys) =>
                      keep(
                        id,
                        command.shortcuts.indexOf(keys),
                        withoutKeys(choices, command, keys),
                      ),
                    reset: () => reset(command),
                    use: (how) => own && answer(own, how),
                  }}
                />
              );
            })}
          </SettingsGroup>
        ))}
      </SettingsPageBody>
    </div>
  );
}

function isChanged(command: AppCommand, choices: KeyChoices) {
  const { normalShortcut: usual, shortcuts } = command;
  const isUsual = shortcuts.length === (usual ? 1 : 0) && shortcuts[0] === usual;
  return !isUsual || withUsualKeys(choices, command) !== choices;
}
