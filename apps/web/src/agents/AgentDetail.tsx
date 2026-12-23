import type { AgentPreference } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { canRun } from "../new-session/choose";
import { listAgents } from "../new-session/agents";
import { listModels, useModelList } from "../new-session/models";
import { useSource, useSourceState, type Agent } from "../sessions";
import { agentPreferences } from "../settings/machine-settings";
import type { SettingState } from "../settings/setting";
import { AgentModels } from "./AgentModels";
import { withPreference, withVariables } from "./preferences";
import { EnvironmentVariables } from "../settings/EnvironmentVariables";
import { plainText } from "../git/paths";

type Preferences = SettingState<NonNullable<ReturnType<typeof agentPreferences.read>>>;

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
  const hidden = useSourceState()?.settings?.agentPreferences?.[agent.id]?.hidden;
  if (!runs || list.status !== "listed" || list.models.length === 0) return null;
  const total = list.models.length;
  const shown = list.models.filter((model) => !hidden?.includes(model.id)).length;
  const models = `${total} ${total === 1 ? "model" : "models"}`;
  return after + (shown === total ? models : `${shown} of ${models} shown`);
}

/** How many providers the models of the agent come from, as far as they are known. */
export function useProviderCount(agent: Agent) {
  const { list } = useModelList(useSource(), agent.id, false);
  if (list.status !== "listed") return 0;
  return new Set(list.models.flatMap((model) => model.provider ?? [])).size;
}

export function AgentDetail({ agent, preferences }: { agent: Agent; preferences: Preferences }) {
  const preference = preferences.value?.[agent.id];
  const locked = preferences.disabled || preferences.value === undefined;
  const secrets = preferences.targets[0]?.source;
  const source = useSource();
  function recheck() {
    for (const each of new Set([source, ...preferences.targets.map((target) => target.source)])) {
      listAgents(each, true, true);
      listModels(each, agent.id);
    }
  }
  function change(edit: (preference: AgentPreference) => AgentPreference) {
    return preferences.write(withPreference(preferences.value, agent.id, edit));
  }
  return (
    <div className="flex flex-col gap-4">
      {preferences.lines.map((line) => (
        <p key={line} className="text-small text-muted">
          {line}
        </p>
      ))}
      {preferences.failure && (
        <p role="alert" className="text-small text-error whitespace-pre-line">
          {preferences.failure}
        </p>
      )}
      {agent.capabilities.models ? (
        <AgentModels agent={agent} preference={preference} locked={locked} change={change} />
      ) : (
        <p className="text-small text-muted">{agent.name} offers no choice of model.</p>
      )}
      <details className="group flex flex-col">
        <summary className="flex cursor-default items-center gap-1 text-ui font-semibold">
          <ChevronRight
            aria-hidden
            className="size-4 text-muted transition-transform group-open:rotate-90"
          />
          Advanced
        </summary>
        <div className="pt-2 pl-5">
          <EnvironmentVariables
            description={`${agent.name} starts with these, over the variables it inherits.`}
            rows={preference?.env ?? []}
            locked={locked || !secrets}
            saveFailure={preferences.failure}
            save={async (rows) => {
              const taken = await change((current) => withVariables(current, rows));
              if (taken) recheck();
              return taken;
            }}
            setSecret={async (name, value) => {
              if (!secrets) return "Connect to change this setting.";
              const outcome = await secrets.setAgentSecret(agent.id, name, value);
              if (!outcome.ok) return plainText(outcome.failure.message);
              recheck();
              return null;
            }}
          />
        </div>
      </details>
    </div>
  );
}
