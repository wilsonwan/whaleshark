import {
  continueAfterLimit,
  keepAwake,
  promptSuggestions,
  snoozeUntilLimit,
  updateByItself,
} from "./machine-settings";
import { DefaultPermissionMode } from "./MachineSetting";
import { NewSessionAgentSetting } from "./NewSessionAgent";
import { SwitchSetting } from "./SettingRows";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";
import { TitleWriterSetting } from "./TitleWriter";

export const updatesByItself = "When this app has a newer server and nothing runs on the computer";

export function SessionsPage() {
  return (
    <SettingsPageBody>
      <SettingsGroup title="New sessions">
        <NewSessionAgentSetting />
        <DefaultPermissionMode />
        <SwitchSetting
          setting={promptSuggestions}
          name="Suggest the next message"
          description="After each answer. Press Tab to take it. Codex uses a little of your usage for each."
        />
      </SettingsGroup>
      <SettingsGroup title="When a limit stops an agent">
        <SwitchSetting
          setting={continueAfterLimit}
          name="Continue when the limit resets"
          description="Up to three times in a row"
        />
        <SwitchSetting setting={snoozeUntilLimit} name="Snooze the session until then" />
      </SettingsGroup>
      <SettingsGroup title="Titles and branch names">
        <TitleWriterSetting />
      </SettingsGroup>
      <SettingsGroup title="Updates">
        <SwitchSetting
          setting={updateByItself}
          name="Update by itself"
          description={updatesByItself}
        />
      </SettingsGroup>
      <SettingsGroup title="Power">
        <SwitchSetting
          setting={keepAwake}
          name="Keep awake while an agent works"
          description="Closing the lid or a low battery still puts the computer to sleep"
        />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
