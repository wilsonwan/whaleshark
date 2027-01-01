import { automaticArchiveFeature } from "@whaleshark/protocol";
import { connectionId, hasFeature } from "../sessions";
import { AutomaticArchive } from "./AutomaticArchive";
import { useSavedSetting } from "../saved-settings";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { useDeliveryChoice, useScope, useTargets, useServerDiscovery } from "./scope";
import { useDesktop } from "../connection";
import { ApprovalSettings } from "./FolderApprovals";
import { WindowsShellSetting } from "./WindowsShell";
import { ForwardSetting } from "./ForwardSetting";
import { useModifiedReturn } from "../composer";
import {
  archiveAfterMerge,
  archiveTimes,
  continueAfterLimit,
  keepAwake,
  promptSuggestions,
  snoozeUntilLimit,
  updateByItself,
} from "./machine-settings";
import { DefaultPermissionMode } from "./MachineSetting";
import { NewSessionAgentSetting } from "./NewSessionAgent";
import { useSetting } from "./setting";
import { SettingRow, SwitchSetting } from "./SettingRows";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { SnoozeChoicesSetting } from "./SnoozeChoices";
import { TitleWriterSetting } from "./TitleWriter";
import { TitleInstructionsSetting } from "./TitleInstructions";

export const updatesByItself = "When this app has a newer server and nothing runs on the computer";

const deliveries = [
  { value: "queue", label: "Wait for the end" },
  { value: "steer", label: "Tell it at once" },
] as const;

export function SessionsPage() {
  const [wait, setWait] = useSavedSetting("sessions.waitForEnd");
  const archive = useSetting(archiveAfterMerge);
  const supported = useDeliveryChoice();
  const { discovery, forwarding } = useServerDiscovery();
  const platform = useDesktop().platform;
  const { chosen, all } = useScope();
  const [target] = useTargets(false);
  const automatic =
    !all && target && hasFeature(target.connection, automaticArchiveFeature) && target.settings;
  const [returnKey, setReturnKey] = useSavedSetting("composer.returnKey");
  const [showSkills, setShowSkills] = useSavedSetting("composer.showSkillsInSlash");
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
      <ApprovalSettings />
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

      <SettingsGroup title="Messages">
        <SettingsRow
          name="Show skills in slash suggestions"
          description="On this device only. When off, use + → Skills to invoke a skill or type : to insert its text."
          control={(id) => (
            <Switch aria-labelledby={id} checked={showSkills} onCheckedChange={setShowSkills} />
          )}
        />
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
      <SettingsGroup title="Snooze">
        <SnoozeChoicesSetting />
      </SettingsGroup>
      {(archive.known || automatic) && (
        <SettingsGroup title="Archive">
          {archive.known && (
            <SettingRow
              name="Archive a session after its pull request was merged"
              description="Wait for all linked pull requests to merge and for work to stop."
              state={archive}
              control={(id) => (
                <Select
                  aria-labelledby={id}
                  className="w-48"
                  items={archiveTimes}
                  value={archive.mixed ? null : archive.value}
                  placeholder="Mixed"
                  disabled={archive.disabled}
                  onValueChange={(value) => void archive.write(value)}
                />
              )}
            />
          )}
          {automatic && target && (
            <AutomaticArchive
              key={JSON.stringify([
                target.machine,
                connectionId(target.connection),
                automatic.archiveInactive,
                automatic.archiveIdleDays,
                automatic.archiveKeepPullRequests,
              ])}
              source={target.source}
              settings={automatic}
            />
          )}
        </SettingsGroup>
      )}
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
        <TitleInstructionsSetting />
      </SettingsGroup>
      <SettingsGroup title="Updates">
        <SwitchSetting
          setting={updateByItself}
          name="Update by itself"
          description={updatesByItself}
        />
      </SettingsGroup>
      {platform !== "windows" && discovery && (
        <SettingsGroup title={forwarding ? "Local servers" : undefined} label="Local servers">
          <ForwardSetting discoveryOnly={!forwarding} />
        </SettingsGroup>
      )}
      <WindowsShellSetting />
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
