import { commands } from "../commands/registry";
import { KeyHint } from "../ui/KeyHint";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

/** Every command that has a shortcut, in registry order. Read only. */
export function ShortcutsPage() {
  return (
    <SettingsPageBody>
      <SettingsGroup title="Keyboard shortcuts">
        {commands.map((command) =>
          command.shortcut ? (
            <SettingsRow
              key={command.id}
              name={command.title}
              control={() => <KeyHint>{command.shortcut}</KeyHint>}
            />
          ) : null,
        )}
      </SettingsGroup>
    </SettingsPageBody>
  );
}
