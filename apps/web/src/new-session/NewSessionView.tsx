import { Fish, Folder } from "lucide-react";
import { useMemo, useState } from "react";
import { findModel, keptLevel } from "../agent-line/choices";
import { ModelPicker, ThinkingPicker } from "../agent-line/ModelPickers";
import { Agents } from "../agents/Agents";
import { commandById, runCommand } from "../commands/registry";
import { clearNewSessionAttachments, readyFiles, useDraft } from "../composer/drafts";
import { blockedBy } from "../composer/attachments";
import { messageText } from "../composer/Composer";
import { composerColumn, MessageField, SendButton } from "../composer/MessageField";
import { modeItems } from "../permissions/ModePicker";
import { startingMode, type PermissionMode } from "../permissions/modes";
import {
  noCapabilities,
  useSource,
  useSourceState,
  type Agent,
  type StartRequest,
} from "../sessions/data";
import { Button } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { Select } from "../ui/Select";
import { useAgentList, useListAgentsWhenShown, type AgentList } from "./agents";
import { canRun, startingAgent, startingProject } from "./choose";
import { newSessionKey, remember, useMemory } from "./memory";
import { useModelList } from "./models";
import { useWorktreeChoice } from "./WorktreeChoice";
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
  const {
    draft: rememberedDraft,
    project: rememberedProject,
    agent: rememberedAgent,
    starting,
    creating,
  } = useMemory();
  const { list, reload } = useAgentList(source);
  useListAgentsWhenShown(source, newSessionKey);
  const noLocalTarget =
    !!state && state.filter === null && !state.machines.some((row) => row.kind === "local");
  const projects =
    state?.projects.filter(
      (row) => !source.forMachine || row.machine === (state.filter ?? "local"),
    ) ?? [];
  const project = startingProject(projects, rememberedProject);
  const agents = list.status === "listed" ? list.agents : [];
  const agent = startingAgent(agents, rememberedAgent);
  const chosenAgent = agents.find((entry) => entry.id === agent);
  const offered = chosenAgent?.modes ?? [];
  const offersModels = chosenAgent?.capabilities.models ?? false;
  const [picked, setPicked] = useState<{ agent: string; mode: PermissionMode } | null>(null);
  const [pickedModel, setPickedModel] = useState<{
    agent: string;
    model: string | null;
    level: string | null;
  } | null>(null);
  const { list: models, reload: reloadModels } = useModelList(
    source,
    agent ?? "",
    agent !== null && offersModels,
  );
  const choice = offersModels && pickedModel?.agent === agent ? pickedModel : null;
  const modelEntry = findModel(models, choice?.model ?? null);
  const listed = models.status === "listed";
  const model = listed ? (modelEntry?.id ?? null) : (choice?.model ?? null);
  const level = listed ? keptLevel(modelEntry, choice?.level ?? null) : (choice?.level ?? null);
  const starts = startingMode(
    offered.map((entry) => entry.mode),
    state?.settings?.defaultPermissionMode ?? null,
  );
  const mode =
    picked?.agent === agent && offered.some((entry) => entry.mode === picked.mode)
      ? picked.mode
      : starts;
  const { draft: inputs, machine, chips, text } = useDraft(newSessionKey);
  const draft = source.forMachine ? text : rememberedDraft;
  const message = messageText(draft);
  const reason = blockedBy(chips, chosenAgent?.capabilities);
  const tree = useWorktreeChoice(project, starting);
  const inputsKey = useMemo(
    () => ({}),
    [draft, project, agent, mode, model, level, tree.choice, tree.connection, tree.bases, chips],
  );
  const [retry, setRetry] = useState<{ request: StartRequest; inputsKey: object } | null>(null);
  if (retry && retry.inputsKey !== inputsKey) setRetry(null);
  const canStart =
    tree.ready &&
    !reason &&
    (message !== "" || chips.length > 0) &&
    project !== null &&
    agent !== null &&
    !starting;
  const unavailable = list.status === "listed" ? agents[0]?.message : undefined;

  const send = (again?: StartRequest) => {
    if (!canStart) return;
    inputs.update({ failure: null });
    setRetry(null);
    const request = again ?? {
      ...(tree.worktree && { worktree: tree.worktree }),
      project,
      agent,
      text: message,
      ...(chips.length && { attachments: readyFiles(chips).map((file) => file.id) }),
      mode,
      model,
      thinkingLevel: level,
    };
    void startNewSession(source, request).then((outcome) => {
      if (outcome?.outcome !== "not-started" || tree.connection !== source.getConnection()) return;
      const { code } = outcome.failure;
      const { worktree } = request;
      if (
        code === "fetch_failed" &&
        worktree?.base.kind === "remote" &&
        worktree.base.fetch !== false
      ) {
        setRetry({
          request: {
            ...request,
            worktree: { ...worktree, base: { ...worktree.base, fetch: false } },
          },
          inputsKey,
        });
      } else if (code === "branch_exists" || code === "invalid_branch") tree.field.current?.focus();
      else reload();
    });
  };

  return (
    <div data-view="new-session" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden p-4">
        <StartContent />
      </div>
      <div className="flex max-h-full shrink-0 flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges]">
        <div data-column className={`${composerColumn} flex flex-col gap-2 pb-4`}>
          <MessageField
            key={machine}
            draft={inputs}
            capabilities={chosenAgent?.capabilities ?? noCapabilities}
            target={project ? { project } : null}
            focusKey={newSessionKey}
            value={draft}
            onChange={(next) => {
              if (source.forMachine) inputs.update({ text: next });
              else clearNewSessionAttachments(next ? inputs : undefined);
              remember({ draft: next });
              inputs.update({ failure: null });
            }}
            onSend={() => send()}
            placeholder="Describe a task or ask a question"
            readOnly={starting}
            action={<SendButton onClick={() => send()} disabled={!canStart} reason={reason} />}
          />
          <div role="status" className="px-3 text-small text-muted empty:hidden">
            {starting ? (creating ? "Creating the worktree…" : "Starting the session") : null}
            {retry && (
              <Button disabled={!canStart} onClick={() => send(retry.request)}>
                Start without fetching
              </Button>
            )}
          </div>
          {unavailable && agent === null ? (
            <p className="px-3 text-small text-muted">{unavailable}</p>
          ) : null}
          {noLocalTarget ? (
            <p className="px-3 text-small text-muted">Choose a machine to start a session.</p>
          ) : projects.length === 0 ? (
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
                  items={projects.map((entry) => ({
                    value: entry.id,
                    label: source.forMachine
                      ? entry.name +
                        " · " +
                        state?.machines.find((m) => m.id === entry.machine)?.name
                      : entry.name,
                  }))}
                  disabled={starting}
                  value={project}
                  onValueChange={(id) => remember({ project: id })}
                />
              </div>
              {tree.controls}
              <AgentPicker
                list={list}
                chosen={agent}
                onChoose={(id) => {
                  setPicked(null);
                  setPickedModel(null);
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
              {agent !== null && offersModels ? (
                <ModelPicker
                  list={models}
                  value={model}
                  busy={false}
                  disabled={false}
                  onChoose={(next) => {
                    if (next !== model) setPickedModel({ agent, model: next, level: null });
                  }}
                  onRetry={reloadModels}
                />
              ) : null}
              {agent !== null && modelEntry && modelEntry.levels.length > 0 ? (
                <ThinkingPicker
                  model={modelEntry}
                  value={level}
                  busy={false}
                  disabled={false}
                  onChoose={(next) => {
                    if (next !== level) setPickedModel({ agent, model, level: next });
                  }}
                />
              ) : null}
            </div>
          )}
          <Agents compact />
        </div>
      </div>
    </div>
  );
}
