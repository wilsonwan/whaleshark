import { defaultModel, findModel } from "../agent-line/choices";
import { useAgentList, useOfferedAgents, useListAgentsWhenShown } from "../new-session/agents";
import { ComposerPicker } from "../new-session/ComposerPicker";
import { memoryFor, newMachine, useMemory } from "../new-session/memory";
import { startingChoice, useModelsOf, usePreset, type Preset } from "../new-session/starting";
import { plainText } from "../git/paths";
import { SourceProvider, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { newSessionAgent } from "./machine-settings";
import type { SettingsTarget } from "./scope";
import { useSetting } from "./setting";
import { SettingRow } from "./SettingRows";

function problemText({ problem, choice, agent }: Preset, name: string): string | null {
  if (!problem || !choice) return null;
  const instead = "Until then, new sessions there start as if nothing was set.";
  const own = agent ? plainText(agent.name) : choice.agent;
  switch (problem) {
    case "missing":
      return `${own} is not available on ${name}. ${instead}`;
    case "cannot-run":
      return `${own} cannot run on ${name}${agent?.message ? `: ${plainText(agent.message)}` : "."} ${instead}`;
    case "no-model":
      return `${own} on ${name} no longer lists the model ${choice.model}. ${instead}`;
  }
}

function presetText({ choice, agent, models }: Preset): string {
  if (!choice) return "Automatic";
  const { model } = choice;
  const entry = model === null ? defaultModel(models) : findModel(models, model);
  const name = entry ? plainText(entry.name) : model;
  return [agent ? plainText(agent.name) : choice.agent, name].filter(Boolean).join(" ");
}

function PresetLine({
  target: { name },
  preset,
  mixed,
  apart = false,
}: {
  target: SettingsTarget;
  preset: Preset;
  mixed: boolean;
  apart?: boolean;
}) {
  const problem = problemText(preset, name);
  return (
    <>
      {(mixed || apart) && (
        <span className="block wrap-anywhere">
          {`${apart ? "Only on " : ""}${name}: ${presetText(preset)}`}
        </span>
      )}
      {problem && (
        <span role="status" className="block wrap-anywhere">
          {problem}
        </span>
      )}
    </>
  );
}

function OtherLine(props: { target: SettingsTarget; mixed: boolean; apart?: boolean }) {
  const source = useSource();
  useListAgentsWhenShown(source, "settings");
  const { list } = useAgentList(source);
  const preset = usePreset(source, list.status === "listed" ? list.agents : null);
  return <PresetLine {...props} preset={preset} />;
}

export function NewSessionAgentSetting() {
  const source = useSource();
  const state = useSetting(newSessionAgent);
  useListAgentsWhenShown(source, "settings");
  const { list, reload } = useOfferedAgents(source);
  const agents = list.status === "listed" ? list.agents : null;
  const preset = usePreset(source, agents);
  useMemory();
  const automatic = !preset.choice;
  const shown =
    preset.choice ??
    startingChoice(agents ?? [], memoryFor(source.machineId ?? newMachine()), preset);
  const agent = agents?.find((entry) => entry.id === shown?.agent);
  const { list: models, reload: reloadModels } = useModelsOf(source, agent, preset);
  const listed = models.status === "listed";
  const model = shown?.model ?? null;
  const gone = automatic && listed && !findModel(models, model);
  const here = state.targets.find((target) => target.source === source);
  return (
    <SettingRow
      name="Agent and model"
      state={state}
      description={
        <>
          {state.known &&
            !state.mixed &&
            state.value === null &&
            (state.targets.length > 1 && here
              ? `Chosen automatically on each computer. Shown for ${here.name}.`
              : "Chosen automatically")}
          {[...state.targets, ...state.apart].map((target) =>
            target.source === source ? (
              <PresetLine
                key={target.machine}
                target={target}
                preset={preset}
                mixed={state.mixed}
                apart={state.apart.includes(target)}
              />
            ) : (
              <SourceProvider key={target.machine} source={target.source}>
                <OtherLine
                  target={target}
                  mixed={state.mixed}
                  apart={state.apart.includes(target)}
                />
              </SourceProvider>
            ),
          )}
        </>
      }
      control={() =>
        state.known && (
          <div className="flex min-w-0 items-center gap-2">
            <ComposerPicker
              key={source.routeKey}
              list={list}
              agent={agent}
              models={models}
              model={gone ? null : model}
              level={gone ? null : (shown?.level ?? null)}
              fast={!gone && !!shown?.fast}
              mode={null}
              automatic={automatic || state.mixed}
              label={
                state.mixed ? "Mixed" : !agent && preset.choice ? preset.choice.agent : undefined
              }
              arrow
              filled
              disabled={state.disabled}
              onPick={({ agent: next, model, level, fast }) =>
                void state.write({ agent: next, model, thinkingLevel: level, fast })
              }
              retryAgents={reload}
              retryModels={reloadModels}
            />
            {(state.mixed || state.value !== null) && (
              <Button disabled={state.disabled} onClick={() => void state.write(null)}>
                Use automatic
              </Button>
            )}
          </div>
        )
      }
    />
  );
}
