import {
  agentAnswerScope,
  agentSettingsAccess,
  subagentDepth,
  subagentFailures,
  subagentsRunning,
} from "./machine-settings";
import { NumberSetting, SwitchSetting } from "./SettingRows";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

export function AgentTools() {
  return (
    <SettingsPageBody>
      <SettingsGroup title="Subagents">
        <NumberSetting
          setting={subagentDepth}
          name="Levels deep"
          description="A subagent can start its own"
          max={8}
          fallback={4}
        />
        <NumberSetting
          setting={subagentsRunning}
          name="At once, in a session"
          max={16}
          fallback={4}
        />
        <NumberSetting
          setting={subagentFailures}
          name="Stop after failed starts in a row"
          max={10}
          fallback={3}
        />
      </SettingsGroup>
      <SettingsGroup title="What agents may do">
        <SwitchSetting
          setting={agentSettingsAccess}
          name="Suggest changes to protected settings"
          description="You approve each one, even with full access"
        />
        <SwitchSetting
          setting={agentAnswerScope}
          name="Answer questions from other sessions"
          description="Never approvals or secrets"
        />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
