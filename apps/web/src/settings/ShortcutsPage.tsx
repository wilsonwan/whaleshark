import { commands, shortcutGroups } from "../commands";
import { KeyCaps } from "../ui/KeyHint";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

/** Every command that has a shortcut. Read only. */
export function ShortcutsPage() {
  return (
    <SettingsPageBody>
      {shortcutGroups(commands).map((group) => (
        <SettingsGroup key={group.name} title={group.name}>
          {group.shortcuts.map(({ name, keys }) => (
            <SettingsRow key={name} name={name} control={() => <KeyCaps keys={keys} />} />
          ))}
        </SettingsGroup>
      ))}
    </SettingsPageBody>
  );
}
