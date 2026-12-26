import { useSavedSetting } from "../saved-settings";
import { Select } from "../ui/Select";
import { useDeliveryChoice, useScope } from "./scope";
import { appScope } from "./MachineCaption";
import { useModifiedReturn } from "../composer";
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
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { TitleWriterSetting } from "./TitleWriter";

export const updatesByItself = "When this app has a newer server and nothing runs on the computer";

const deliveries = [
  { value: "queue", label: "Wait for the end" },
  { value: "steer", label: "Tell it at once" },
] as const;

export function SessionsPage() {
  const [wait, setWait] = useSavedSetting("sessions.waitForEnd");
  const supported = useDeliveryChoice();
  const { chosen } = useScope();
  const [returnKey, setReturnKey] = useSavedSetting("composer.returnKey");
  const sendKey = useModifiedReturn();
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
      {supported && (
        <SettingsGroup title="Sending">
          <SettingsRow
            name="Messages while the agent works"
            description={chosen && "Applies to all computers"}
            control={(id) => (
              <Select
                aria-labelledby={id}
                items={deliveries}
                value={wait ? "queue" : "steer"}
                onValueChange={(value) => setWait(value === "queue")}
                className="w-48"
              />
            )}
          />
        </SettingsGroup>
      )}

      <SettingsGroup title="Messages" caption={appScope}>
        <SettingsRow
          name="Return key"
          description={
            returnKey === "newline"
              ? `Press ${sendKey} to send`
              : "Press Shift+Enter for a new line"
          }
          control={(id) => (
            <Select
              aria-labelledby={id}
              className="w-56"
              items={[
                { value: "send", label: "Sends the message" },
                { value: "newline", label: "Starts a new line" },
              ]}
              value={returnKey}
              onValueChange={setReturnKey}
            />
          )}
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
