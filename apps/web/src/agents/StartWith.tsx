import { SettingsRow } from "../settings";
import type { Agent, Model } from "../sessions";
import { Select } from "../ui/Select";
import type { AgentSetup } from "./preferences";

const agentsDefault = "";

export function StartWith({
  agent,
  models,
  setup,
  locked,
  change,
}: {
  agent: Agent;
  models: readonly Model[];
  setup: AgentSetup;
  locked: boolean;
  change: (edit: (setup: AgentSetup) => AgentSetup) => Promise<boolean>;
}) {
  const value = setup.startWith ?? agentsDefault;
  const items = [
    { value: agentsDefault, label: "The agent's default" },
    ...(value !== agentsDefault && !models.some((model) => model.id === value)
      ? [{ value, label: value, disabled: true }]
      : []),
    ...models.map((model) => ({
      value: model.id,
      label: model.name,
      ...(model.provider && { note: model.provider }),
    })),
  ];
  return (
    <SettingsRow
      name="Model to start with"
      description={`What the picker chooses when you switch to ${agent.name}`}
      control={(nameId) => (
        <div className="w-56 max-w-full">
          <Select
            aria-labelledby={nameId}
            items={items}
            value={value}
            disabled={locked}
            onValueChange={(next) =>
              void change((current) => ({
                ...current,
                startWith: next === agentsDefault ? undefined : next,
              }))
            }
          />
        </div>
      )}
    />
  );
}
