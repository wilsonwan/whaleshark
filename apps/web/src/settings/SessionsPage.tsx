import { continueAfterLimit, promptSuggestions, snoozeUntilLimit } from "./machine-settings";
import { MachineCaption } from "./MachineCaption";
import { DefaultPermissionMode } from "./MachineSetting";
import { openSettings } from "../shell/overlays";
import { SwitchSetting } from "./SettingRows";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

export function SessionsPage() {
  return (
    <SettingsPageBody>
      <MachineCaption />
      <SettingsGroup title="New sessions">
        <p className="px-3.5 py-1.5 text-small text-muted">
          The agent and model new sessions start with are set in{" "}
          <button type="button" className="underline" onClick={() => openSettings("agents")}>
            Agents
          </button>
          .
        </p>
        <DefaultPermissionMode />
      </SettingsGroup>
      <SettingsGroup title="Composer">
        <SwitchSetting
          setting={promptSuggestions}
          name="Suggest next prompt"
          description="After a turn, show the message the agent predicts you send next. Tab or Right arrow puts it in the composer. For some agents each suggestion counts toward usage: for Codex each one is an extra small request."
        />
      </SettingsGroup>
      <SettingsGroup title="When a limit stops a turn">
        <p className="px-3.5 py-1.5 text-small text-muted">
          Snooze lasts until a known reset. Continuation schedules a fixed message one minute after
          the reset, up to three consecutive automatic turns to avoid an endless loop. Sending a
          message or switching continuation off cancels pending continuation. Both settings can be
          on together.
        </p>
        <SwitchSetting setting={continueAfterLimit} name="Continue after the limit resets" />
        <SwitchSetting setting={snoozeUntilLimit} name="Snooze until the limit resets" />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
