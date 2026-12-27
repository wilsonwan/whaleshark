import { useState, useLayoutEffect } from "react";
import {
  acceptsNative,
  browserKeys,
  commands,
  shortcutGroups,
  recordedKeys,
  refusal,
  overlap,
} from "../commands";
import { useSavedSetting } from "../saved-settings";
import { Button } from "../ui/Button";
import { KeyCaps } from "../ui/KeyHint";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

type Edit = { id: string; failure?: string; takeover?: string };

export function ShortcutsPage() {
  const [choices, save] = useSavedSetting("keyboard.shortcuts");
  const [edit, setEdit] = useState<Edit>();
  const groups = shortcutGroups(commands, "", true);
  const rows = groups.flatMap((group) => group.shortcuts);
  const conflicts = (id: string, keys: string) =>
    rows.filter(
      ({ command }) =>
        command.id !== id &&
        keys === (choices[command.id] === undefined ? command.normalShortcut : command.shortcut) &&
        overlap(id, command.id),
    );
  function conflictNames(id: string, keys: string) {
    const taken = conflicts(id, keys);
    const names = taken.map((row) => row.name);
    if (
      acceptsNative(id, "browser") &&
      !rows.some((row) => row.keys === keys && acceptsNative(row.command.id, "browser"))
    ) {
      const control = browserKeys.find((item) => item.keys === keys);
      if (control) names.push(control.name);
    }
    return names;
  }
  function change(id: string, keys: string | null, confirmed = false) {
    if (keys && !confirmed && conflictNames(id, keys).length) {
      setEdit({ id, takeover: keys });
      return;
    }
    const next = { ...choices };
    if (keys) for (const row of conflicts(id, keys)) next[row.command.id] = null;
    if (keys === rows.find((row) => row.command.id === id)?.command.normalShortcut) delete next[id];
    else next[id] = keys;
    save(next);
    setEdit(undefined);
  }

  const recording = edit && !edit.takeover ? edit.id : undefined;
  useLayoutEffect(() => {
    if (!recording) return;
    const id = recording;
    const inUse = rows.filter((row) => overlap(id, row.command.id)).map((row) => row.keys);
    const normal = rows.find((row) => row.command.id === id)?.command.normalShortcut;
    if (normal) inUse.push(normal);
    function record(event: KeyboardEvent) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || event.isComposing) return;
      if (event.key === "Escape") return setEdit(undefined);
      const keys = recordedKeys(event, inUse);
      if (!keys) return;
      if (keys === "Backspace") return change(id, null);
      const failure = refusal(keys, event);
      if (failure) setEdit({ id, failure });
      else change(id, keys);
    }
    window.addEventListener("keydown", record, true);
    return () => window.removeEventListener("keydown", record, true);
  });
  return (
    <SettingsPageBody>
      {groups.map((group, index) => (
        <SettingsGroup
          key={group.name}
          title={group.name}
          caption={index === 0 && !edit && "Choose a shortcut to change it"}
          actions={
            index === 0 &&
            Object.keys(choices).length > 0 && (
              <Button
                variant="quiet"
                size="small"
                onClick={() => {
                  setEdit(undefined);
                  save({});
                }}
              >
                Reset all
              </Button>
            )
          }
        >
          {group.shortcuts.map(({ name, keys, command }) => {
            const { id, normalShortcut } = command;
            const active = recording === id;
            const takeover = edit?.id === id && edit.takeover;
            const taken = takeover ? conflictNames(id, takeover) : [];
            return (
              <SettingsRow
                key={id}
                name={name}
                description={active ? "Esc to cancel · Backspace to remove" : undefined}
                failure={active ? edit?.failure : undefined}
                control={() => (
                  <>
                    <Button
                      size="small"
                      variant="quiet"
                      className="px-1"
                      aria-label={`Change shortcut for ${name}`}
                      aria-description={
                        active
                          ? "Press keys. Escape to cancel. Backspace to remove."
                          : keys || "None"
                      }
                      data-record-shortcut={active ? "" : undefined}
                      onBlur={() => {
                        if (active) setEdit(undefined);
                      }}
                      onClick={() => setEdit(active ? undefined : { id })}
                    >
                      {active ? (
                        <span className="text-appr-badge-fg">Press keys…</span>
                      ) : keys ? (
                        <KeyCaps keys={keys} />
                      ) : (
                        "None"
                      )}
                    </Button>
                    {keys !== normalShortcut && normalShortcut && (
                      <Button
                        size="small"
                        variant="quiet"
                        aria-label={`Reset shortcut for ${name}`}
                        title={`Reset to ${normalShortcut}`}
                        onClick={() => change(id, normalShortcut)}
                      >
                        Reset
                      </Button>
                    )}
                  </>
                )}
                below={
                  takeover
                    ? () => (
                        <div className="flex flex-wrap items-center gap-2 text-small">
                          <span className="text-appr-badge-fg">
                            {taken.length
                              ? `Move ${takeover} from ${taken.join(" and ")} to ${name}?`
                              : `Use ${takeover}?`}
                          </span>
                          <div className="ml-auto flex gap-2">
                            <Button size="small" variant="quiet" onClick={() => setEdit(undefined)}>
                              Cancel
                            </Button>
                            <Button size="small" onClick={() => change(id, takeover, true)}>
                              Use {takeover}
                            </Button>
                          </div>
                        </div>
                      )
                    : undefined
                }
              />
            );
          })}
        </SettingsGroup>
      ))}
    </SettingsPageBody>
  );
}
