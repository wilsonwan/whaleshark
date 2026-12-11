import { Fish, Folder } from "lucide-react";
import { useState } from "react";
import { commandById, runCommand } from "../commands/registry";
import { messageText } from "../composer/Composer";
import { clearFailure, useFailure } from "../composer/failures";
import { composerColumn, MessageField, SendButton } from "../composer/MessageField";
import { modeItems } from "../permissions/ModePicker";
import { startingMode, type PermissionMode } from "../permissions/modes";
import { useSource, useSourceState, type Agent } from "../sessions/data";
import { Button } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { Select } from "../ui/Select";
import { useAgentList, type AgentList } from "./agents";
import { canRun, startingAgent, startingProject } from "./choose";
import { newSessionKey, remember, useMemory } from "./memory";
import { startNewSession } from "./start";

function Shortcut({ commandId }: { commandId: string }) {
  const command = commandById(commandId);
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 text-small text-muted">
      <span className="min-w-0 truncate">{command.title}</span>
      <KeyHint className="shrink-0">{command.shortcut}</KeyHint>
    </div>
  );
}

function StartContent() {
  return (
    <div className="flex w-full min-w-0 flex-col items-center gap-5">
      <span className="flex size-14 items-center justify-center rounded-xl bg-btn-primary text-btn-primary-fg">
        <Fish aria-hidden className="size-7" strokeWidth={1.5} />
      </span>
      <p className="max-w-full truncate text-title tracking-[0.08em] uppercase">Whaleshark</p>
      <div className="flex w-56 max-w-full flex-col gap-2">
        <Shortcut commandId="session.new" />
        <Shortcut commandId="palette.open" />
      </div>
    </div>
  );
}

const agentItems = (agents: readonly Agent[]) =>
  agents.map((agent) => ({
    value: agent.id,
    label: agent.name,
    disabled: !canRun(agent),
    detail: canRun(agent) ? undefined : (agent.message ?? undefined),
  }));

function AgentPicker({
  list,
  chosen,
  onChoose,
  onRetry,
}: {
  list: AgentList;
  chosen: string | null;
  onChoose: (agent: string) => void;
  onRetry: () => void;
}) {
  if (list.status === "failed") {
    return (
      <div className="flex min-w-0 items-center gap-2 text-small">
        <span className="min-w-0 text-error wrap-anywhere">{list.message}</span>
        <Button onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  const listed = list.status === "listed";
  return (
    <div className="@container w-56 max-w-full min-w-0">
      <Select
        aria-label="Agent"
        items={listed ? agentItems(list.agents) : []}
        value={chosen}
        onValueChange={onChoose}
        placeholder={listed ? "No agent can run" : "Loading agents"}
        disabled={!listed || list.agents.length === 0}
      />
    </div>
  );
}

export function NewSessionView() {
  const source = useSource();
  const state = useSourceState();
  const { draft, project: rememberedProject, agent: rememberedAgent, starting } = useMemory();
  const { list, reload } = useAgentList(source);
  const failure = useFailure(newSessionKey);
  const projects = state?.projects ?? [];
  const project = startingProject(projects, rememberedProject);
  const agents = list.status === "listed" ? list.agents : [];
  const agent = startingAgent(agents, rememberedAgent);
  const offered = agents.find((entry) => entry.id === agent)?.modes ?? [];
  const [picked, setPicked] = useState<{ agent: string; mode: PermissionMode } | null>(null);
  const starts = startingMode(
    offered.map((entry) => entry.mode),
    state?.settings?.defaultPermissionMode ?? null,
  );
  const mode =
    picked?.agent === agent && offered.some((entry) => entry.mode === picked.mode)
      ? picked.mode
      : starts;
  const message = messageText(draft);
  const canStart = message !== "" && project !== null && agent !== null && !starting;
  const unavailable = list.status === "listed" ? agents[0]?.message : undefined;

  const send = () => {
    if (!canStart) return;
    clearFailure(newSessionKey);
    void startNewSession(source, {
      project,
      agent,
      text: message,
      mode,
      model: null,
      thinkingLevel: null,
    }).then((outcome) => {
      if (outcome?.outcome === "not-started") reload();
    });
  };

  return (
    <div data-view="new-session" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden p-4">
        <StartContent />
      </div>
      <div className="flex shrink-0 flex-col overflow-hidden [scrollbar-gutter:stable_both-edges]">
        <div data-column className={`${composerColumn} flex flex-col gap-2 pb-4`}>
          <MessageField
            focusKey={newSessionKey}
            value={draft}
            onChange={(next) => {
              remember({ draft: next });
              clearFailure(newSessionKey);
            }}
            onSend={send}
            placeholder="Describe a task or ask a question"
            failure={failure}
            readOnly={starting}
            action={<SendButton onClick={send} disabled={!canStart} />}
          />
          <div role="status" className="px-3 text-small text-muted empty:hidden">
            {starting ? "Starting the session" : null}
          </div>
          {unavailable && agent === null ? (
            <p className="px-3 text-small text-muted">{unavailable}</p>
          ) : null}
          {projects.length === 0 ? (
            <div className="flex items-center gap-3 px-3 text-small text-muted">
              <span>Add a project to start a session</span>
              <Button onClick={() => runCommand(commandById("project.add"))}>Add project</Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
              <div className="@container w-56 max-w-full min-w-0">
                <Select
                  aria-label="Project"
                  icon={<Folder aria-hidden />}
                  items={projects.map((entry) => ({ value: entry.id, label: entry.name }))}
                  value={project}
                  onValueChange={(id) => remember({ project: id })}
                />
              </div>
              <AgentPicker
                list={list}
                chosen={agent}
                onChoose={(id) => {
                  setPicked(null);
                  remember({ agent: id });
                }}
                onRetry={reload}
              />
              {agent !== null && mode !== null ? (
                <div className="@container w-56 max-w-full min-w-0">
                  <Select
                    aria-label="Permission mode"
                    items={modeItems(offered)}
                    value={mode}
                    onValueChange={(next) => setPicked({ agent, mode: next })}
                  />
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
