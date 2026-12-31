import { Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type AppCommand,
  allCommands,
  freePlace,
  isKept,
  sameKeys,
  shortcutGroups,
  withKeys,
  withoutKeys,
  withUsualKeys,
} from "../commands";
import { useBindings, type Bindings } from "../saved-settings";
import { useFromSource, useSource } from "../sessions";
import { tooMany, useRecordShortcut } from "./use-record-shortcut";
import { useOverlays } from "../shell";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { KeyCaps } from "../ui/KeyHint";
import { Select as SearchSelect } from "../ui/SearchSelect";
import { sharedKeys, takenAway, type Taken, whoHas } from "./key-questions";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";
import { keyButtonMark, recordingButton, ShortcutRow } from "./ShortcutRow";

interface Edit {
  id: string;
  /** The place among the keys of the command that changes. */
  at: number;
  before: Bindings;
  isRecording?: boolean;
  replacing?: string;
  when?: string;
  failure?: string;
  /** What is to be saved once it is said whose the keys are to be. */
  question?: Taken & { keys: string; next: Bindings };
}

export function ShortcutsPage() {
  const [choices, save] = useBindings();
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<Edit>();
  if (edit && edit.before !== choices) setEdit(undefined);
  const [beforeReset, setBeforeReset] = useState<{ before: Bindings; after: Bindings }>();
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
      const buttons = [
        ...(page.current?.querySelectorAll<HTMLElement>(`[${keyButtonMark}]`) ?? []),
      ].filter((button) => button.getAttribute(keyButtonMark) === was.id);
      (buttons[was.at] ?? buttons.at(-1))?.focus();
    }
    if (added.current) recordingButton()?.scrollIntoView?.({ block: "center" });
    added.current = false;
  });

  const source = useSource();
  const commands = useFromSource(
    () => allCommands(source),
    (before, after) =>
      before.length === after.length &&
      before.every(({ id, title }, at) => id === after[at]?.id && title === after[at]?.title),
  );
  const { all, rows, items, shared } = useMemo(() => {
    const all = shortcutGroups(commands, "", "all");
    const rows = all.flatMap((group) => group.shortcuts);
    const items = rows.map(({ name, command }) => ({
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
    }));
    return { all, rows, items, shared: sharedKeys(commands, choices) };
  }, [commands, choices]);
  const nameOf = (id: string) => rows.find(({ command }) => command.id === id)?.name ?? id;
  const filtered = useMemo(
    () => (query.trim() ? shortcutGroups(commands, query, "all") : undefined),
    [query, commands],
  );
  const groups = filtered ?? all;

  function keep(id: string, at: number, next: Bindings) {
    changed.current = { id, at };
    if (!isKept(next)) return setEdit({ id, at, before: choices, failure: tooMany });
    save(next);
    setBeforeReset(undefined);
    setEdit(undefined);
  }
  function offer(command: AppCommand, at: number, keys: string, next: Bindings) {
    const taken = whoHas(command, keys, choices, next);
    if (taken) setEdit({ id: command.id, at, before: choices, question: { ...taken, keys, next } });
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
    if (
      usual &&
      (typeof choices[command.id] === "object" || !shortcuts.some((keys) => sameKeys(keys, usual)))
    )
      offer(command, 0, usual, next);
    else keep(command.id, 0, next);
  }

  const command = commands.find(({ id }) => id === edit?.id);
  useRecordShortcut(
    edit?.isRecording && command
      ? {
          command,
          name: nameOf(command.id),
          at: edit.at,
          stop: () => stop(edit),
          fail: (failure) => setEdit({ ...edit, failure }),
          change(keys) {
            const { id, at } = edit;
            const current = edit.replacing;
            if (keys)
              offer(command, at, keys, withKeys(choices, command, keys, current, edit.when));
            else if (current) keep(id, at, withoutKeys(choices, command, current));
            else stop(edit);
          },
        }
      : undefined,
  );
  function stop({ id, at }: Pick<Edit, "id" | "at">) {
    changed.current = { id, at };
    setEdit(undefined);
  }

  const canUndo =
    beforeReset !== undefined && JSON.stringify(beforeReset.after) === JSON.stringify(choices);
  const resetAll = (
    <Button
      variant="quiet"
      size="small"
      onClick={() => {
        setEdit(undefined);
        const after = canUndo
          ? beforeReset.before
          : commands.reduce((next, command) => withUsualKeys(next, command), choices);
        setBeforeReset(canUndo ? undefined : { before: choices, after });
        save(after);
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
            items={items}
            finalFocus={() => recordingButton() ?? true}
            onValueChange={(id) => {
              const command = commands.find((each) => each.id === id);
              if (!command) return;
              added.current = true;
              setQuery("");
              setEdit({ id, at: command.shortcuts.length, before: choices, isRecording: true });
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
                  shared={shared(command)}
                  nameOf={nameOf}
                  recording={own?.isRecording ? own.at : undefined}
                  pendingRule={own?.when}
                  question={own?.question}
                  failure={own?.failure}
                  canAdd={freePlace(command, choices) !== undefined}
                  canReset={isChanged(command, choices)}
                  acts={{
                    record: (at) =>
                      setEdit({
                        id,
                        at,
                        before: choices,
                        replacing: command.shortcuts[at],
                        isRecording: true,
                      }),
                    rule: (keys, when) => {
                      if (!keys && own?.isRecording) setEdit({ ...own, when });
                      if (keys)
                        offer(
                          command,
                          command.shortcuts.indexOf(keys),
                          keys,
                          withKeys(choices, command, keys, keys, when),
                        );
                    },
                    revise: (when) => {
                      if (!own?.question) return;
                      const { keys, next } = own.question;
                      offer(command, own.at, keys, withKeys(next, command, keys, keys, when));
                    },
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

function isChanged(command: AppCommand, choices: Bindings) {
  const { normalShortcut: usual, shortcuts } = command;
  const isUsual = shortcuts.length === (usual ? 1 : 0) && shortcuts[0] === usual;
  return !isUsual || withUsualKeys(choices, command) !== choices;
}
