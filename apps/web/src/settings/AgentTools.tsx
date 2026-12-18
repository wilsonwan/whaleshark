import {
  agentAnswerScope,
  agentSettingsAccess,
  subagentDepth,
  subagentFailures,
  subagentsRunning,
} from "./machine-settings";
import { MachineCaption } from "./MachineCaption";
import { NumberSetting, SwitchSetting } from "./SettingRows";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

const limits = [
  {
    setting: subagentDepth,
    name: "Maximum nesting depth",
    max: 8,
    fallback: 4,
    description: "Launch depth includes links to top-level sessions started by an agent.",
  },
  {
    setting: subagentsRunning,
    name: "Maximum running at once per session",
    max: 16,
    fallback: 4,
    description:
      "Counts direct subagents, including those holding a session open for background work.",
  },
  {
    setting: subagentFailures,
    name: "Stop after this many failed starts in a row",
    max: 10,
    fallback: 3,
    description: "Each calling session has its own count of consecutive failed starts.",
  },
] as const;

const access = [
  {
    setting: agentSettingsAccess,
    name: "Let agents propose changes to protected settings",
    description:
      "Agents may then read the default permission mode, default project trust and three subagent limits and propose changes. Every change needs your approval, even in full access. Changing a default never changes a live mode or an existing project’s trust.",
  },
  {
    setting: agentAnswerScope,
    name: "Let agents answer ordinary questions from other sessions",
    description:
      "When off, agents can only answer sessions they launched directly. When on, they can also answer other sessions on the same connection. Agents cannot answer themselves, act above their mode, or answer or dismiss approvals, secret requests, trust questions or person-only requests.",
  },
] as const;

export function AgentTools() {
  return (
    <SettingsPageBody>
      <MachineCaption />
      <SettingsGroup title="Subagent limits">
        {limits.map((limit) => (
          <NumberSetting key={limit.setting.id} {...limit} />
        ))}
        <p className="px-3.5 py-1.5 text-small text-muted">
          Starts over a limit are refused without queuing. Lowering a limit does not stop existing
          work.
        </p>
      </SettingsGroup>
      <SettingsGroup title="Agent access">
        {access.map((item) => (
          <SwitchSetting key={item.setting.id} {...item} />
        ))}
        <p className="px-3.5 py-1.5 text-small text-muted">
          Even with both switches on, agent tools cannot read or change either switch, grant
          themselves authority, manage MCP servers or their switches (including their own), import
          servers, sign in or retrieve credentials. These rules apply to agent tools. A program
          running as your user may still access your files.
        </p>
      </SettingsGroup>
    </SettingsPageBody>
  );
}
