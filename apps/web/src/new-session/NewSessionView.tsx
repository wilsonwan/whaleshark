import { useSpeechTarget } from "../dictation/place";
import { localMachine } from "../desktop/server";
import { ProjectIcon } from "../projects/ProjectIcon";
import { Fish, Mic } from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { defaultModel, findModel, keptLevel } from "../agent-line/choices";
import { ComposerPicker } from "./ComposerPicker";
import { Agents } from "../agents/Agents";
import { MachineChoice } from "../machines/MachineChoice";
import { ConnectionNotice } from "../connection/ConnectionNotice";
import { inSentence } from "../machines/name";
import { ready } from "../sessions/merged-source";
import { openAddProject } from "../shell/overlays";
import { activeRecording, dictate, micBusy } from "../composer/dictate";
import { DeafNotice } from "../composer/DeafNotice";
import { recordClip, stopRecording, turnIntoText } from "../composer/recording";
import { sendsRecordings, useSendRecordings } from "../dictation/send-recordings";
import { DictationBar } from "../composer/DictationBar";
import { useDictationSource } from "../dictation/source";
import { dictationShortcut } from "../dictation/display";
import { registerDictation, toggleDictation, type HeldShortcut } from "../dictation/shortcut";
import { IconButton } from "../ui/IconButton";
import { commandById } from "../commands/registry";
import {
  clearNewSessionAttachments,
  readyFiles,
  useDraft,
  type Chip,
  type Draft,
} from "../composer/drafts";
import { blockedBy } from "../composer/attachments";
import { messageText } from "../composer/Composer";
import { composerColumn, MessageField, SendButton } from "../composer/MessageField";
import { modeName, startingMode } from "../permissions/modes";
import {
  noCapabilities,
  useConnection,
  useSource,
  useSourceState,
  type Agent,
  type Model,
  type StartRequest,
} from "../sessions/data";
import { Button } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { Select } from "../ui/Select";
import { useOfferedAgents, useListAgentsWhenShown, type AgentList } from "./agents";
import { canRun, startingProject } from "./choose";
import { newSessionKey, remember, useMemory } from "./memory";
import { carriedText, pickedMode, startingChoice, useModelsOf, usePreset } from "./starting";
import { useWorktreeChoice } from "./WorktreeChoice";
import { chooseTarget, startNewSession } from "./start";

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

export function AgentPicker({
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

function useRetryInputs(
  draft: string,
  project: string | null,
  agent: string | null,
  mode: StartRequest["mode"],
  model: string | null,
  level: string | null,
  fast: boolean,
  ultracode: boolean,
  tree: ReturnType<typeof useWorktreeChoice>,
  chips: ReturnType<typeof useDraft>["chips"],
) {
  return useMemo(
    () =>
      [
        draft,
        project,
        agent,
        mode,
        model,
        level,
        fast,
        ultracode,
        tree.fetchBeforeWorktree,
        tree.choice,
        tree.connection,
        tree.bases,
        chips,
      ] as const,
    [
      draft,
      project,
      agent,
      mode,
      model,
      level,
      fast,
      ultracode,
      tree.fetchBeforeWorktree,
      tree.choice,
      tree.connection,
      tree.bases,
      chips,
    ],
  );
}

export function NewSessionView() {
  const source = useSource();
  const state = useSourceState();
  const {
    draft: rememberedDraft,
    project: rememberedProject,
    agent: rememberedAgent,
    prepared,
    starting,
    creating,
    picked,
    pickedModel,
    carried,
    carriedMode,
  } = useMemory();
  const { list, reload } = useOfferedAgents(source);
  useListAgentsWhenShown(source, newSessionKey);
  const target = state?.machines.find((row) => row.id === source.machineId);
  const live = !source.forMachine || !!(target?.active && ready(target.connection));
  const connection = useConnection();
  const serverDown = connection.source === "server" && connection.state.state !== "connected";
  const projects =
    state?.projects.filter((row) => !source.forMachine || row.machine === target?.id) ?? [];
  if (source.forMachine)
    projects.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const { draft: inputs, machine, chips, text, dictation } = useDraft(newSessionKey);
  const available = startingProject(projects, rememberedProject);
  const project =
    source.forMachine && inputs.occupied && available !== rememberedProject ? null : available;
  const chosenProject = projects.find((row) => row.id === project);
  useLayoutEffect(() => {
    if (target && live && project && project !== rememberedProject) remember({ project });
  }, [target, live, project, rememberedProject]);
  const agents = list.status === "listed" ? list.agents : [];
  const preset = usePreset(source, list.status === "listed" ? list.agents : null);
  const choice = startingChoice(agents, { agent: rememberedAgent, pickedModel, prepared }, preset);
  const agent = choice?.agent ?? null;
  const chosenAgent = agents.find((entry) => entry.id === agent);
  const offered = chosenAgent?.modes ?? [];
  const offersModels = chosenAgent?.capabilities.models ?? false;
  const { list: models, reload: reloadModels } = useModelsOf(source, chosenAgent, preset);
  const wanted = offersModels ? (choice?.model ?? null) : null;
  const modelEntry = findModel(models, wanted);
  const listed = models.status === "listed" || (models.status === "failed" && !!source.forMachine);
  const model = listed ? (modelEntry?.id ?? null) : wanted;
  const level = listed ? keptLevel(modelEntry, choice?.level ?? null) : (choice?.level ?? null);
  const starts = startingMode(
    offered.map((entry) => entry.mode),
    state?.settings?.defaultPermissionMode ?? null,
  );
  const mode = pickedMode(picked, agent, offered, !!carriedMode) ?? starts;
  const field = useRef<HTMLTextAreaElement>(null);
  const draft = source.forMachine ? text : rememberedDraft;
  const message = messageText(draft);
  const running = modelEntry ?? (wanted === null ? defaultModel(models) : undefined);
  const place = target?.name ?? "this connection";
  const modeNote =
    carriedMode && picked && mode !== null && mode !== picked.mode && chosenAgent
      ? `${modeName(picked.mode)} is not offered by ${chosenAgent.name} on ${place}; using ${modeName(mode)}.`
      : null;
  const modelNote = carried
    ? carriedText(
        pickedModel,
        choice,
        models,
        place,
        (modelEntry ?? (model === null ? defaultModel(models) : undefined))?.name ??
          chosenAgent?.name,
      )
    : null;
  const switchedNote = [modelNote, modeNote].filter(Boolean).join(" ") || null;
  const hears = !!chosenAgent?.capabilities.audio || !!running?.audio;
  const reason = blockedBy(chips, chosenAgent && { ...chosenAgent.capabilities, audio: hears });
  const deafChip = hears ? undefined : chips.find((chip) => chip.file.kind === "audio");
  const tree = useWorktreeChoice(project, starting);
  const fast = !!(choice?.fast && modelEntry?.fast);
  const [ultraMachine, setUltraMachine] = useState<string | null>(null);
  const ultracode = agent === "claudecode" && machine === ultraMachine;
  const retryInputs = useRetryInputs(
    draft,
    project,
    agent,
    mode,
    model,
    level,
    fast,
    ultracode,
    tree,
    chips,
  );
  const [retry, setRetry] = useState<{
    request: StartRequest;
    retryInputs: typeof retryInputs;
  } | null>(null);
  if (retry && retryInputs !== retry.retryInputs) setRetry(null);
  const canStart =
    live &&
    !activeRecording(inputs) &&
    dictation?.kind !== "recording" &&
    (!source.forMachine || !offersModels || models.status !== "loading") &&
    tree.ready &&
    !reason &&
    (message !== "" || chips.length > 0) &&
    project !== null &&
    agent !== null &&
    !starting;
  const unavailable = list.status === "listed" ? agents[0]?.message : undefined;

  const send = (again?: StartRequest) => {
    if (!canStart || (source.forMachine && !ready(source.getConnection()))) return;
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
      ...(fast && { fast }),
      ...(ultracode && { ultracode }),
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
          retryInputs,
        });
      } else if (code === "branch_exists" || code === "invalid_branch") field.current?.focus();
      else reload();
    });
  };

  return (
    <div data-view="new-session" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden p-4">
        <StartContent />
      </div>
      <div className="flex max-h-full shrink-0 flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges]">
        <div data-column className={`${composerColumn} flex flex-col gap-2 pb-2`}>
          {source.forMachine && dictation && (
            <DictationBar bar={dictation} dismiss={() => inputs.update({ dictation: undefined })} />
          )}
          {deafChip && (
            <NewDeafNotice
              field={field}
              draft={inputs}
              chip={deafChip}
              model={running}
              project={project}
              agent={agent}
            />
          )}

          {serverDown && <ConnectionNotice hasData={false} />}
          <MessageField
            compact
            fieldRef={field}
            key={machine}
            draft={inputs}
            capabilities={chosenAgent?.capabilities ?? noCapabilities}
            target={project ? { project } : null}
            focusKey={newSessionKey}
            value={draft}
            onChange={(next) => {
              if (source.forMachine) inputs.update({ text: next });
              else {
                clearNewSessionAttachments(next ? inputs : undefined);
                remember({ draft: next });
              }
              inputs.update({ failure: null });
            }}
            onSend={() => send()}
            placeholder="Describe a task or ask a question"
            readOnly={starting || !live || !!activeRecording(inputs)}
            action={
              <>
                {target && (
                  <NewDictation
                    field={field}
                    draft={inputs}
                    project={project}
                    agent={agent}
                    hears={hears}
                    disabled={!live || starting}
                  />
                )}
                {(message || chips.length > 0) && (
                  <SendButton onClick={() => send()} disabled={!canStart} reason={reason} />
                )}
              </>
            }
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
          <div className="session-options flex flex-wrap items-center gap-x-2 gap-y-1 px-1">
            <MachineChoice compact onChoose={chooseTarget} />
            {source.forMachine && !target ? (
              <p className="px-3 text-small text-muted">Choose a connection to start a session.</p>
            ) : !live ? null : projects.length === 0 ? (
              <div className="flex items-center gap-3 px-3 text-small text-muted">
                <span>
                  {target
                    ? "Add a project on " + inSentence(target.name) + " to start a session"
                    : "Add a project to start a session"}
                </span>
                <Button onClick={() => openAddProject("elsewhere", target?.id)}>Add project</Button>
              </div>
            ) : (
              <>
                <div className="@container w-56 max-w-full min-w-0">
                  <Select
                    aria-label="Project"
                    placeholder="Choose a project"
                    icon={
                      chosenProject && (
                        <ProjectIcon project={chosenProject.id} name={chosenProject.name} />
                      )
                    }
                    items={projects.map((entry) => ({
                      value: entry.id,
                      label: entry.name,
                      icon: <ProjectIcon project={entry.id} name={entry.name} />,
                    }))}
                    disabled={starting}
                    value={project}
                    onValueChange={(id) => remember({ project: id })}
                  />
                </div>
                {tree.controls}
              </>
            )}
            {live && (
              <ComposerPicker
                key={machine}
                list={list}
                agent={chosenAgent}
                models={models}
                model={model}
                level={level}
                mode={mode}
                fast={fast}
                onPick={({ agent: id, ...next }) => {
                  const name =
                    (id === agent ? findModel(models, next.model)?.name : undefined) ??
                    (next.model === null
                      ? agents.find((entry) => entry.id === id)?.name
                      : undefined);
                  remember({
                    agent: id,
                    prepared: true,
                    carried: false,
                    ...(id !== agent && { picked: undefined }),
                    pickedModel: { agent: id, ...next, ...(name && { name }) },
                  });
                }}
                onPickMode={(mode) =>
                  agent && remember({ picked: { agent, mode }, carriedMode: false })
                }
                ultracode={ultracode}
                toggleUltracode={() => setUltraMachine(ultracode ? null : machine)}
                disabled={starting}
                retryAgents={reload}
                retryModels={reloadModels}
              />
            )}
          </div>
          {live && switchedNote && (
            <p role="status" className="px-3 text-right text-small text-muted wrap-anywhere">
              {switchedNote}
            </p>
          )}
          {live && <Agents compact />}
        </div>
      </div>
    </div>
  );
}

function NewDeafNotice({
  field,
  draft,
  chip,
  model,
  project,
  agent,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  draft: Draft;
  chip: Chip;
  model: Model | undefined;
  project: string | null;
  agent: string | null;
}) {
  const voice = useDictationSource();
  const source = useSource();
  const speech = useSpeechTarget(source.machineId ?? localMachine);
  const { dictation } = useSyncExternalStore(draft.subscribe, draft.read);
  return (
    <DeafNotice
      model={model}
      busy={micBusy(dictation)}
      turn={() =>
        field.current &&
        void turnIntoText(draft, chip, source, voice, speech(), newSessionKey, field.current, {
          project,
          agent,
        })
      }
    />
  );
}

function NewDictation({
  field,
  draft,
  project,
  agent,
  hears,
  disabled,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  draft: Draft;
  project: string | null;
  agent: string | null;
  hears: boolean;
  disabled: boolean;
}) {
  const recordsAsIs = useSendRecordings() && hears;
  const hearing = useRef(hears);
  hearing.current = hears;
  const voice = useDictationSource();
  const source = useSource();
  const speech = useSpeechTarget(source.machineId ?? localMachine);
  const held = useRef<HeldShortcut | undefined>(undefined);
  const kind = draft.read().dictation?.kind;
  useLayoutEffect(() => {
    if (disabled) return;
    return registerDictation(
      held,
      () => {
        if (!ready(source.getConnection())) return;
        if (sendsRecordings() && hearing.current) return recordClip(draft, voice, source);
        if (!field.current) return;
        field.current.focus();
        dictate(draft, speech(), voice, source, newSessionKey, field.current, { project, agent });
      },
      () => {
        const kind = draft.read().dictation?.kind;
        return kind === "listening" || kind === "recording";
      },
      () => stopRecording(draft, "finish"),
      () => stopRecording(draft, "cancel"),
    );
  }, [draft, voice, speech, source, disabled, field, project, agent]);
  useLayoutEffect(
    () => () => {
      held.current = undefined;
      stopRecording(draft, "cancel");
    },
    [draft, disabled],
  );
  return (
    <IconButton
      label={recordsAsIs ? "Record" : "Dictate"}
      shortcut={dictationShortcut}
      icon={<Mic />}
      pressed={kind === "listening" || kind === "recording"}
      disabled={disabled || kind === "transcribing" || kind === "downloading"}
      onPressedChange={toggleDictation}
    />
  );
}
