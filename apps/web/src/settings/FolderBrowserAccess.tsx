import { agentBrowserAccessFeature } from "@whaleshark/protocol";
import { useState, useSyncExternalStore } from "react";
import { type changeable, useComputers } from "../projects";
import { connectionId, hasFeature } from "../sessions";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { useSelectAction } from "../ui/useSelectAction";
import { SettingsGroup, SettingsRow } from "./SettingsGroup";

type Targets = ReturnType<typeof changeable>;

export function FolderBrowserAccess({ targets }: { targets: Targets }) {
  const computers = useComputers();
  const supported = targets.filter(({ source }) =>
    hasFeature(source.getConnection(), agentBrowserAccessFeature),
  );
  if (!supported.length) return null;
  return (
    <SettingsGroup title="Browser">
      {supported.map(({ source, project }) => (
        <Choice
          key={JSON.stringify([project.machine, project.id, connectionId(source.getConnection())])}
          source={source}
          project={project}
          computer={
            targets.length > 1
              ? (computers.find(({ id }) => id === project.machine)?.name ?? project.machine)
              : undefined
          }
        />
      ))}
    </SettingsGroup>
  );
}

function Choice({ source, project, computer }: Targets[number] & { computer: string | undefined }) {
  const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);
  const inherited = state?.settings?.agentBrowserAccess ?? true;
  const choice = project.agentBrowserAccess;
  const effective = choice ?? inherited;
  const [failure, setFailure] = useState<string | null>(null);
  const { run, busy } = useSelectAction();
  async function save(value: boolean | null) {
    if (busy) return;
    setFailure(null);
    const result = await run(() =>
      source.setProjectChoices(project.id, { agentBrowserAccess: value }),
    );
    if (!result.ok) setFailure(result.failure.message);
  }
  return (
    <SettingsRow
      name="Agent browser access"
      description={`${computer ? computer + " · " : ""}${effective ? "On" : "Off"} · ${choice === undefined ? "Using the computer setting" : "Chosen for this folder"}. Changes apply when the agent next starts.`}
      failure={failure}
      control={(id) => (
        <Switch
          aria-labelledby={id}
          checked={effective}
          disabled={busy}
          onCheckedChange={(value) => void save(value)}
        />
      )}
      below={
        choice === undefined
          ? undefined
          : () => (
              <Button disabled={busy} onClick={() => void save(null)}>
                Use computer setting
              </Button>
            )
      }
    />
  );
}
