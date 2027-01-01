import { startingMode, type PermissionMode } from "../permissions";
import type { MissionAgent } from "@whaleshark/protocol";
import { ComposerPicker, startingChoice, useModelsOf, usePreset } from "../new-session";
import { useListAgentsWhenShown, useOfferedAgents } from "../new-session";
import { chosenModel } from "../agent-line";
import { useSource, type Agent } from "../sessions";
import { Line } from "../schedules";

/** The agent and model new sessions start with here, and the agents there are. */
export function useStartingAgent(page = "missions", project?: string) {
  const source = useSource();
  const { list, reload } = useOfferedAgents(source, undefined, project);
  useListAgentsWhenShown(source, page);
  const agents = list.status === "listed" ? list.agents : null;
  const preset = usePreset(source, agents);
  const choice = agents && startingChoice(agents, undefined, preset);
  const starting: MissionAgent | null = choice && {
    agent: choice.agent,
    model: choice.model,
    thinkingLevel: choice.model === null ? null : choice.level,
  };
  return { list, reload, preset, starting };
}

type Starting = ReturnType<typeof useStartingAgent>;

export const agentIn = ({ list }: Pick<Starting, "list">, value: MissionAgent | null) =>
  list.status === "listed" ? list.agents.find(({ id }) => id === value?.agent) : undefined;

/** Why an agent cannot do the work, or undefined when it can. */
export const unable = (agent: Agent | undefined, coordinates: boolean) =>
  !agent
    ? "Choose an agent."
    : agent.state !== "ready"
      ? `${agent.name} is not ready.`
      : coordinates && agent.tools === false
        ? `${agent.name} can’t use Whaleshark’s tools to manage parts and start sessions.`
        : undefined;

export function coordinatorProblem(
  agent: Agent | undefined,
  mode: PermissionMode | undefined,
  preferred: string | null,
) {
  const problem = unable(agent, true);
  if (problem || !agent?.modes?.length) return problem;
  const offered = agent.modes.map((offer) => offer.mode);
  if (mode ? !offered.includes(mode) : !startingMode(offered, preferred))
    return `Choose a permission level that ${agent.name} offers.`;
}

export function AgentLine({
  label,
  hint,
  from,
  value,
  error,
  onChange,
}: {
  label: string;
  hint?: string | undefined;
  from: Starting;
  value: MissionAgent | null;
  error?: string | undefined;
  onChange: (value: MissionAgent) => void;
}) {
  const source = useSource();
  const agent = agentIn(from, value);
  const models = useModelsOf(source, agent, from.preset);
  const shown = from.list.status === "listed" && from.list.folder && !agent ? null : value;
  return (
    <Line label={label} hint={hint} error={error}>
      <div className="max-w-full min-w-0 rounded-full bg-control [&>button]:ml-0!">
        <ComposerPicker
          list={from.list}
          agent={agent}
          chosen={shown?.agent}
          models={models.list}
          model={shown?.model ?? null}
          level={shown?.thinkingLevel ?? null}
          mode={null}
          arrow
          disabled={false}
          onPick={({ agent, model, level }) => {
            const chosen = model === null ? null : chosenModel(agent, model);
            onChange({ agent, model: chosen, thinkingLevel: chosen === null ? null : level });
          }}
          retryAgents={from.reload}
          retryModels={models.reload}
        />
      </div>
    </Line>
  );
}
