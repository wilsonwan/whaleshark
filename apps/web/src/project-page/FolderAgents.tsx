import { folderAgentsFeature } from "@whaleshark/protocol";
import { useState } from "react";
import { AgentMark } from "../agent-line";
import { folderAgentEnabled, isRemoved, stateWords } from "../agents";
import { useAgentList, useListAgentsWhenShown } from "../new-session";
import {
  hasFeature,
  useConnection,
  useSource,
  useSourceState,
  type Agent,
  type Project,
} from "../sessions";
import { SettingsGroup, SettingsRow } from "../settings";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";

export function FolderAgents({ project }: { project: Project }) {
  if (!hasFeature(useConnection(), folderAgentsFeature)) return null;
  return <Rows project={project} />;
}

function Rows({ project }: { project: Project }) {
  const source = useSource();
  const settings = useSourceState()?.settings;
  useListAgentsWhenShown(source, "project");
  const { list, reload } = useAgentList(source);
  return (
    <SettingsGroup
      title="Agents in this folder"
      note="These switches apply only to this folder on this computer. Installation, sign-in and other agent settings stay with the computer."
    >
      {list.status === "loading" && "Loading agents…"}
      {list.status === "failed" && (
        <div role="alert">
          {list.message} <Button onClick={reload}>Try again</Button>
        </div>
      )}
      {list.status === "listed" &&
        list.agents.map((agent) =>
          isRemoved(settings, agent.id) ? null : (
            <Row
              key={agent.id}
              agent={agent}
              project={project}
              enabled={folderAgentEnabled(settings, project, agent.id)}
            />
          ),
        )}
    </SettingsGroup>
  );
}

function Row({ agent, project, enabled }: { agent: Agent; project: Project; enabled: boolean }) {
  const source = useSource();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const own = Object.hasOwn(project.agentOverrides ?? {}, agent.id);
  async function save(value: boolean | null) {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    const result = await source.setProjectChoices(project.id, {
      agentOverride: { agent: agent.id, enabled: value },
    });
    if (!result.ok) setFailure(result.failure.message);
    setSaving(false);
  }
  return (
    <div className="flex items-center ps-3.5">
      <AgentMark agent={agent.id} size="size-6" />
      <div className="min-w-0 flex-1">
        <SettingsRow
          name={agent.name}
          description={stateWords(agent) + (own ? " · Set here" : " · Uses computer setting")}
          failure={failure}
          control={() => (
            <div className="flex items-center gap-3">
              {own && (
                <Button
                  size="small"
                  aria-label={"Use computer setting for " + agent.name}
                  disabled={saving}
                  onClick={() => void save(null)}
                >
                  Use computer setting
                </Button>
              )}
              <Switch
                aria-label={agent.name + " in this folder"}
                data-folder-agent={agent.id}
                data-folder-id={project.id}
                checked={enabled}
                disabled={saving}
                onCheckedChange={(value) => void save(value)}
              />
            </div>
          )}
        />
      </div>
    </div>
  );
}
