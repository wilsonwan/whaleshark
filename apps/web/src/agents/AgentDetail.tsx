import { LaunchSettings, SettingsFolder } from "./LaunchSettings";
import { quickReplyDefault, type AgentVariable } from "@whaleshark/protocol";
import { SettingsGroup, SharedOrOnlyHere, SwitchSetting } from "../settings";
import { connectionId, SourcesSwitch, useUsageSources } from "../usage";
import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { canRun } from "../new-session/choose";
import { listAgents } from "../new-session/agents";
import { listModels, useModelList } from "../new-session/models";
import { failed, useConnection, useSource, useSourceState, type Agent } from "../sessions";
import { settingFailure, type SettingState } from "../settings/setting";
import { AgentModels } from "./AgentModels";
import {
  agentChoices,
  agentSetup,
  visibility,
  withSetup,
  withVariables,
  type AgentChoices,
  type AgentSetup,
} from "./preferences";
import { EnvironmentVariables } from "../settings/EnvironmentVariables";

type Preferences = SettingState<AgentChoices>;

/** " · 3 of 12 models shown", or " · 12 models" with none hidden, once the agent has listed them. */
export function ShownModels({
  agent,
  counted,
  after,
}: {
  agent: Agent;
  /** Whether to ask the agent for its models. */
  counted: boolean;
  /** What stands between it and the text before it. */
  after: string;
}) {
  const source = useSource();
  const runs = agent.capabilities.models && canRun(agent);
  const { list } = useModelList(source, agent.id, runs && counted);
  const settings = useSourceState()?.settings;
  if (!runs || list.status !== "listed" || list.models.length === 0) return null;
  const total = list.models.length;
  const visible = visibility(agentSetup(agentChoices(settings), agent.id));
  const shown = list.models.filter((model) => visible(model.id)).length;
  const models = `${total} ${total === 1 ? "model" : "models"}`;
  return after + (shown === total ? models : `${shown} of ${models} shown`);
}

/** How many providers the models of the agent come from, as far as they are known. */
export function useProviderCount(agent: Agent) {
  const { list } = useModelList(useSource(), agent.id, false);
  if (list.status !== "listed") return 0;
  return new Set(list.models.flatMap((model) => model.provider ?? [])).size;
}

export function AgentDetail({
  agent,
  preferences,
  computer,
  showModels = true,
}: {
  agent: Agent;
  preferences: Preferences;
  computer?: string;
  showModels?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const { value } = preferences;
  const setup = useMemo(() => agentSetup(value, agent.id), [value, agent.id]);
  const locked = preferences.disabled || preferences.value === undefined;
  const failure = settingFailure(preferences, computer);
  const secrets = preferences.targets[0]?.source;
  const source = useSource();
  const settings = preferences.targets[0]?.settings;
  const sources = useUsageSources(source, connectionId(useConnection()), settings)?.sources;
  const quickReplies =
    agent.capabilities.sideChat && agent.capabilities.steer && settings?.quickReplies;
  const usage = sources?.find((entry) => entry.agent === agent.id);
  const usageSwitch = usage && settings?.usageSources && (
    <SourcesSwitch of={usage} answers={settings.usageSources} computer={computer} />
  );
  function recheck() {
    for (const each of new Set([source, ...preferences.targets.map((target) => target.source)])) {
      listAgents(each, true, true);
      void listModels(each, agent.id);
    }
  }
  async function saveVariables(rows: AgentVariable[], changed: string[]) {
    const taken = await preferences.write({
      ...withSetup(value, agent.id, (current) => withVariables(current, rows)),
      changed: { agentPreferences: changed.map((name) => `${agent.id}/env/${name}`) },
    });
    if (taken) recheck();
    return taken;
  }
  function change(edit: (setup: AgentSetup) => AgentSetup) {
    return preferences.write(withSetup(preferences.value, agent.id, edit));
  }
  return (
    <div className="flex flex-col gap-4">
      {preferences.lines.map((line) => (
        <p key={line} className="text-small text-muted">
          {line}
        </p>
      ))}
      {failure && (
        <p role="alert" className="text-small text-error whitespace-pre-line">
          {failure}
        </p>
      )}
      {value && (
        <SharedOrOnlyHere
          source={source}
          settings={settings}
          names={["agentPreferences", ...(value.onlyModels ? (["onlyModels"] as const) : [])]}
          value={{
            agentPreferences: value.agentPreferences,
            ...(value.onlyModels && { onlyModels: value.onlyModels }),
          }}
          shared={computer ? "" : "Which models agents show is the same on all your computers."}
          computer={computer}
          disabled={locked}
        />
      )}
      {(quickReplies || usageSwitch) && (
        <SettingsGroup>
          {quickReplies && (
            <SwitchSetting
              own
              computer={computer}
              name={
                computer
                  ? "Quick replies while it works on " + computer
                  : "Quick replies while it works"
              }
              description="Codex and Pi read the whole conversation again for each quick reply, which can cost much more."
              setting={{
                id: "quickReplies",
                read: ({ quickReplies }) =>
                  quickReplies && (quickReplies[agent.id] ?? quickReplyDefault(agent.id)),
                change: (enabled) => ({
                  quickReplies: { ...quickReplies, [agent.id]: enabled },
                  changed: { quickReplies: [agent.id] },
                }),
              }}
            />
          )}
          {usageSwitch}
        </SettingsGroup>
      )}
      {!showModels ? null : agent.capabilities.models ? (
        <AgentModels agent={agent} setup={setup} locked={locked} change={change} />
      ) : (
        <p className="text-small text-muted">{agent.name} offers no choice of model.</p>
      )}
      <details
        onToggle={(event) => {
          if (event.currentTarget.open) setOpened(true);
        }}
        key={JSON.stringify([source.machineId, agent.id])}
        className="group flex flex-col"
      >
        <summary className="flex cursor-default items-center gap-1 text-ui font-semibold">
          <ChevronRight
            aria-hidden
            className="size-4 text-muted transition-transform group-open:rotate-90"
          />
          Advanced{computer && " on " + computer}
        </summary>
        <div className="flex flex-col gap-4 pt-2 pl-5">
          {opened && (
            <LaunchSettings
              agent={agent.id}
              computer={computer}
              locked={locked}
              recheck={recheck}
            />
          )}
          <SettingsFolder
            agent={agent.id}
            rows={setup.env ?? []}
            locked={locked}
            save={saveVariables}
          />
          <EnvironmentVariables
            description="Put proxy addresses and credentials here. Use secret values for credentials and keep them out of arguments."
            rows={setup.env ?? []}
            locked={locked || !secrets}
            saveFailure={failure}
            save={saveVariables}
            setSecret={async (...args) => {
              if (!secrets) return failed("Connect to change this setting.");
              const outcome = await secrets.setAgentSecret(agent.id, ...args);
              if (outcome.ok) recheck();
              return outcome;
            }}
          />
        </div>
      </details>
    </div>
  );
}
