import { useSpeechTarget } from "../dictation/place";
import { localMachine } from "../desktop/server";
import { ProjectIcon } from "../projects/ProjectIcon";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { defaultModel, findModel, keptLevel } from "../agent-line/choices";
import { ComposerPicker } from "./ComposerPicker";
import { MachineChoice } from "../machines/MachineChoice";
import { ConnectionNotice } from "../connection";
import { inSentence } from "../machines/name";
import { openAddProject } from "../shell/overlays";
import {
  activeRecording,
  dictate,
  finishBeforeSend,
  micBusy,
  sendsWhenReady,
} from "../composer/dictate";
import { DeafNotice } from "../composer/DeafNotice";
import { recordClip, stopRecording, turnIntoText, useEscapeToCancel } from "../composer/recording";
import { DictationBar } from "../composer/DictationBar";
import { useDictationSource } from "../dictation/source";
import { registerDictation, toggleDictation } from "../dictation/shortcut";
import {
  clearNewSessionAttachments,
  readyFiles,
  usableChips,
  useDraft,
  type Chip,
  type Draft,
} from "../composer/drafts";
import { blockedBy } from "../composer/attachments";
import { messageText } from "../composer/Composer";
import { DictationControls, EndButton, sendHints, sendWaits, useBox } from "../composer";
import {
  beforeSession,
  NewConversationPanel,
  useConversationSession,
  useStartConversation,
} from "../conversation";
import { MessageField } from "../composer/MessageField";
import { modeName, startingMode } from "../permissions";
import {
  ready,
  noCapabilities,
  useConnection,
  useSource,
  useSourceState,
  type Model,
  type StartRequest,
} from "../sessions";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { useOfferedAgents, useListAgentsWhenShown } from "./agents";
import { canRun, pickable, startingProject } from "./choose";
import { newMachine, newSessionKey, remember, selectTarget, useMemory } from "./memory";
import { carriedText, pickedMode, startingChoice, useModelsOf, usePreset } from "./starting";
import { useWorktreeChoice } from "./WorktreeChoice";
import { automationRequest, chooseTarget, startNewSession } from "./start";
import { readSavedSetting, useSavedSetting } from "../saved-settings/store";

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

const notReadyText = "The session could not start yet.";

export function NewSessionView({ automation = false }: { automation?: boolean | undefined }) {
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
  const {
    draft: inputs,
    machine,
    chips,
    text,
    dictation,
    from,
    base: proposedBase,
  } = useDraft(newSessionKey);
  const wantedProject = rememberedProject ?? inputs.project ?? null;
  const available = startingProject(projects, wantedProject);
  const project =
    source.forMachine && inputs.occupied && available !== wantedProject ? null : available;
  const chosenProject = projects.find((row) => row.id === project);
  useLayoutEffect(() => {
    if (target && live && project && project !== rememberedProject) remember({ project });
  }, [target, live, project, rememberedProject]);
  useLayoutEffect(() => {
    if (project) inputs.belongsTo(project);
  }, [inputs, project]);
  const agents = list.status === "listed" ? pickable(list.agents, rememberedAgent) : [];
  const preset = usePreset(source, list.status === "listed" ? list.agents : null);
  const choice = startingChoice(agents, { agent: rememberedAgent, pickedModel, prepared }, preset);
  const agent = choice?.agent ?? null;
  const chosenAgent = agents.find((entry) => entry.id === agent);
  const offered = chosenAgent?.modes ?? [];
  const unable = automation && chosenAgent?.tools === false;
  const able = agents.find((entry) => canRun(entry) && entry.tools !== false);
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
  const offline = live || !target ? undefined : `${target.name} is not connected`;
  const reason =
    offline ??
    (unable ? `${chosenAgent.name} cannot make automations` : undefined) ??
    blockedBy(chips, chosenAgent && { ...chosenAgent.capabilities, audio: hears });
  const deafChip = hears ? undefined : chips.find((chip) => chip.file.kind === "audio");
  const tree = useWorktreeChoice(
    project,
    starting,
    from && from.project === project ? (proposedBase ?? null) : undefined,
  );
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
  const dictating = !!activeRecording(inputs);
  const speaking = dictating || dictation?.kind === "recording";
  const sending = sendsWhenReady(dictation);
  const sendable = message !== "" || usableChips(chips).length > 0;
  const startable =
    live &&
    (!source.forMachine || !offersModels || models.status !== "loading") &&
    tree.ready &&
    !reason &&
    project !== null &&
    agent !== null &&
    !starting;
  const canStart = startable && (sendable || speaking);
  const conversing = useConversationSession() === beforeSession;
  const startConversation = useStartConversation(beforeSession);
  const talks =
    !!startConversation && !!target && startable && !sendable && !speaking && !conversing;
  const start = async (text: string, again?: StartRequest): Promise<string | null> => {
    if (!startable || (source.forMachine && !ready(source.getConnection())))
      return reason ?? notReadyText;
    inputs.update({ failure: null });
    setRetry(null);
    const request = again ?? {
      ...(tree.worktree && { worktree: tree.worktree }),
      project,
      agent,
      text: automation ? automationRequest(text) : text,
      ...(usableChips(chips).length && { attachments: readyFiles(chips).map((file) => file.id) }),
      mode,
      model,
      thinkingLevel: level,
      ...(fast && { fast }),
      ...(ultracode && { ultracode }),
    };
    const outcome = await startNewSession(source, request);
    if (outcome?.outcome !== "not-started") return outcome ? null : notReadyText;
    const { code, message } = outcome.failure;
    if (tree.connection === source.getConnection()) {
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
    }
    return message;
  };

  const [due, setDue] = useState(0);
  const startDue = useRef(() => {});
  useEffect(() => {
    startDue.current = () => {
      if (startable && sendable) void start(message);
      else inputs.update({ failure: `${notReadyText} Press Send again.` });
    };
  });
  useEffect(() => {
    if (due) startDue.current();
  }, [due]);
  const send = () => {
    if (!canStart || agent === null) return;
    if (dictation && !micBusy(dictation)) inputs.update({ dictation: undefined });
    finishBeforeSend(inputs, agent, () => setDue((times) => times + 1));
  };

  return (
    <div data-view="new-session" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div data-column className="m-auto flex w-full max-w-[712px] flex-col gap-5 p-4">
        <h1 className="text-center text-heading">
          {automation ? "What should run automatically?" : "What should your agent do?"}
        </h1>
        <div className="flex flex-col">
          {source.forMachine && <DictationBar draft={inputs} bar={dictation} />}
          {conversing && (
            <NewConversationPanel
              agent={agent}
              project={project}
              start={(said) => start(said)}
              onClosed={() => field.current?.focus()}
            />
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
          {serverDown && (
            <div className="box-row">
              <ConnectionNotice hasData={false} />
            </div>
          )}
          <MessageField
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
            onSend={send}
            placeholder={
              automation ? "Say what to do, and when" : "Describe a task or ask a question"
            }
            readOnly={starting || (!!source.forMachine && !target) || dictating || sending}
            offline={offline}
            action={
              <>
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
                {target && (
                  <NewDictation
                    field={field}
                    draft={inputs}
                    project={project}
                    agent={agent}
                    hears={hears}
                    disabled={!live || starting || conversing}
                  />
                )}
                <EndButton
                  action={
                    talks
                      ? { kind: "voice" }
                      : {
                          kind: "send",
                          disabled: !canStart,
                          ...(!sending && reason && { reason }),
                          ...(!reason && !sendable && !speaking && { reason: "Write a message" }),
                          ...(speaking && { hint: sendHints[dictating ? "words" : "recording"] }),
                          ...(sending && { working: sendWaits[dictating ? "words" : "recording"] }),
                        }
                  }
                  onPress={(kind) => {
                    if (kind === "voice") {
                      if (dictation && !micBusy(dictation)) inputs.update({ dictation: undefined });
                      return startConversation?.();
                    }
                    field.current?.focus();
                    send();
                  }}
                />
              </>
            }
          />
          <div role="status" className="px-3 pt-2 text-small text-muted empty:hidden">
            {starting ? (creating ? "Creating the worktree…" : "Starting the session") : null}
            {retry && (
              <Button
                disabled={!startable || speaking}
                onClick={() => void start(message, retry.request)}
              >
                Start without fetching
              </Button>
            )}
          </div>
          <div className="session-options flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pt-2">
            {live && projects.length > 0 && (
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
            )}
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
              tree.controls
            )}
          </div>
          {live && unable && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pt-2 text-small text-muted"
            >
              <span>
                {chosenAgent.name} cannot make automations.
                {!able && " No agent here that is ready can."}
              </span>
              {able && (
                <Button
                  size="small"
                  disabled={starting}
                  onClick={() =>
                    remember({
                      agent: able.id,
                      prepared: true,
                      carried: false,
                      picked: undefined,
                      pickedModel: { agent: able.id, model: null, level: null },
                    })
                  }
                >
                  Use {able.name}
                </Button>
              )}
            </div>
          )}
          {live && switchedNote && (
            <p role="status" className="px-3 pt-2 text-small text-muted wrap-anywhere">
              {switchedNote}
            </p>
          )}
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
  const [sendsRecordings] = useSavedSetting("dictation.sendRecordings");
  const recordsAsIs = sendsRecordings && hears;
  const hearing = useRef(hears);
  hearing.current = hears;
  const voice = useDictationSource();
  const source = useSource();
  const speech = useSpeechTarget(source.machineId ?? localMachine);
  useLayoutEffect(() => {
    if (disabled) return;
    return registerDictation({
      rank: "page",
      start: () => {
        if (!ready(source.getConnection())) return;
        field.current?.focus();
        if (readSavedSetting("dictation.sendRecordings") && hearing.current)
          return recordClip(draft, voice, source, newSessionKey);
        if (!field.current) return;
        dictate(draft, speech(), voice, source, newSessionKey, field.current, { project, agent });
      },
      listening: () => {
        const kind = draft.read().dictation?.kind;
        return kind === "listening" || kind === "recording";
      },
      finish: () => stopRecording(draft, "finish"),
    });
  }, [draft, voice, speech, source, disabled, field, project, agent]);
  const { machineId } = source;
  const openMachine = useCallback(() => {
    if (machineId && machineId !== newMachine()) selectTarget(machineId);
  }, [machineId]);
  useBox(draft, field, openMachine);
  useEscapeToCancel(draft);
  return (
    <DictationControls
      bar={draft.read().dictation}
      records={recordsAsIs}
      sendShowsWork
      disabled={disabled}
      onPress={toggleDictation}
    />
  );
}
