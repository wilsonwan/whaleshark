import { registerAgentPicker } from "../agent-line";
import { comparisonsFor, ComparisonRows } from "./ComparisonRows";
import { modeName } from "../permissions";
import {
  modelComparisonFeature,
  cliConversationsFeature,
  noFolderFeature,
  worktreePreparationFeature,
} from "@whaleshark/protocol";
import { ArrowRight, ArrowUp, ChevronDown, FolderPlus, MessageSquare } from "lucide-react";
import { commandById, registerSendNext } from "../commands";
import { useSpeechTarget } from "../dictation/place";
import { localMachine } from "../desktop/server";
import { useFolderOrder } from "../folder-pins";
import {
  FolderDialog,
  ProjectIcon,
  CloneStrip,
  useIncoming,
  waitForClone,
  showProject,
} from "../projects";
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
import { ComposerPicker, offeredChoices } from "./ComposerPicker";
import { MachineChoice } from "../machines/MachineChoice";
import { preferredContextTier, copilotOptionsFeature } from "@whaleshark/protocol";
import { ConnectionNotice } from "../connection";
import { inSentence } from "../machines/name";
import { openCli, openAddProject } from "../shell";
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
  draftFor,
  keepWords,
  isCurrentDraft,
  machineOf,
  useDraft,
  type Chip,
  type Draft,
} from "../composer/drafts";
import { blockedBy } from "../composer/attachments";
import { messageText } from "../composer/Composer";
import {
  DictationControls,
  EndButton,
  hasComment,
  keepTried,
  sendHints,
  sendWaits,
  tooLong,
  useBox,
  WaitingForConnection,
  useSendKey,
  withExcerpts,
} from "../composer";
import {
  beforeSession,
  followManualStart,
  NewConversationPanel,
  useConversationSession,
  useStartConversation,
} from "../conversation";
import { MessageField } from "../composer/MessageField";
import {
  archivedFolderText,
  newKey,
  entryOf,
  hasFeature,
  projectOn,
  ready,
  noCapabilities,
  useConnection,
  useSource,
  useSourceState,
  type Model,
  type StartRequest,
} from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { Select } from "../ui/Select";
import { useOfferedAgents, useListAgentsWhenShown } from "./agents";
import { canRun, pickable, startingProject } from "./choose";
import {
  getMemory,
  newMachine,
  newSessionKey,
  pickedIn,
  pickMode,
  pickModel,
  remember,
  useMemory,
} from "./memory";
import { lastUsed } from "./last-used";
import { carriedText, modeToStart, startingChoice, useModelsOf, usePreset } from "./starting";
import { useWorktreeChoice } from "./WorktreeChoice";
import {
  archivedDestination,
  automationRequest,
  chooseTarget,
  pendingStart,
  startNewSession,
  withoutFetching,
} from "./start";
import { type NewSessionBox, startInBackground } from "./start-next";
import { StartRows } from "./StartRows";
import { type Seat, useAutomatic } from "./automatic";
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
  contextTier: string | undefined,
  selectedTier: string | undefined,
  copilotAgent: string | undefined,
  tree: ReturnType<typeof useWorktreeChoice>,
  chips: ReturnType<typeof useDraft>["chips"],
  acpOptions: StartRequest["acpOptions"],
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
        contextTier,
        selectedTier,
        copilotAgent,
        tree.fetchBeforeWorktree,
        tree.choice,
        tree.connection,
        tree.bases,
        chips,
        acpOptions,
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
      contextTier,
      selectedTier,
      copilotAgent,
      tree.fetchBeforeWorktree,
      tree.choice,
      tree.connection,
      tree.bases,
      chips,
      acpOptions,
    ],
  );
}

/** The choice that adds a project, among the ids of projects. */
const addsProject = "add";

const notReadyText = "The session could not start yet.";

export function NewSessionView({ automation = false }: { automation?: boolean | undefined }) {
  const source = useSource();
  const sendKey = useSendKey();
  const state = useSourceState();
  const {
    incoming: cloneDestination,
    draft: rememberedDraft,
    project: rememberedProject,
    starting,
    creating,
    kept,
    carried,
    prepared,
    named,
  } = useMemory();
  const destinationKey = cloneDestination?.target;
  const incoming = useIncoming(source);
  const cloning = destinationKey && incoming?.target === destinationKey ? incoming : undefined;
  const locked = starting || !!cloning?.waiting;
  useListAgentsWhenShown(source, newSessionKey);
  const target = state?.machines.find((row) => row.id === source.machineId);
  const live = !source.forMachine || !!(target?.active && ready(target.connection));
  const connection = useConnection();
  const serverDown =
    connection.source === "server" &&
    connection.state.state !== "connected" &&
    connection.state.state !== "no-machine";
  const order = useFolderOrder();
  const projects =
    state?.projects.filter(
      (row) =>
        !row.withoutFolder && !row.archived && (!source.forMachine || row.machine === target?.id),
    ) ?? [];
  if (source.forMachine)
    projects.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  projects.sort(order.compare);
  const {
    draft: inputs,
    machine,
    chips,
    excerpts,
    text,
    dictation,
    from,
    base: proposedBase,
  } = useDraft(newSessionKey);
  const wantedProject = rememberedProject ?? inputs.project ?? null;
  const offersNoFolder = !automation && hasFeature(connection, noFolderFeature);
  const none = source.forMachine ? target?.id + "/" + noFolderFeature : noFolderFeature;
  const available =
    offersNoFolder &&
    (wantedProject === none ||
      !projects.length ||
      state?.projects.some((row) => row.id === wantedProject && row.withoutFolder))
      ? none
      : startingProject(projects, wantedProject);
  const wantedArchived = state?.projects.some((row) => row.id === wantedProject && row.archived);
  const archivedDraft = !destinationKey && wantedArchived && (inputs.occupied || !!rememberedDraft);
  const project =
    destinationKey ||
    archivedDraft ||
    (source.forMachine && inputs.occupied && available !== wantedProject)
      ? null
      : available;
  const withoutFolder = project === none;
  const chosenProject = projects.find((row) => row.id === project);
  const { list, reload, allOff } = useOfferedAgents(source, undefined, chosenProject?.id);
  const needsAgent = live && !serverDown && allOff && chosenProject;
  const enableAgent = "Enable an agent for this folder before sending.";
  // Only the lack of a folder chose this, so the first folder added takes its place.
  const onlyForNow =
    withoutFolder && wantedProject === null && !rememberedDraft && !inputs.occupied;
  useLayoutEffect(() => {
    if (
      (target || wantedArchived) &&
      live &&
      project &&
      !onlyForNow &&
      project !== rememberedProject
    )
      remember({ project });
  }, [target, wantedArchived, live, project, onlyForNow, rememberedProject]);
  useLayoutEffect(() => {
    if (project && !onlyForNow) inputs.belongsTo(project);
  }, [inputs, project, onlyForNow]);
  const picked = pickedIn({ carried, kept, prepared }, chosenProject);
  const insisted = carried.model || prepared.model ? picked.model?.agent : null;
  const agents = list.status === "listed" ? pickable(list.agents, insisted) : [];
  const preset = usePreset(
    source,
    list.status === "listed" ? list.agents : null,
    chosenProject?.startAgent,
  );
  const sessions = state?.sessions;
  const machineId = source.forMachine ? target?.id : undefined;
  const used = useMemo(
    () =>
      lastUsed(
        (sessions ?? []).filter((row) => machineId === undefined || row.machine === machineId),
      ),
    [sessions, machineId],
  );
  const choice = startingChoice(agents, picked.model, preset, used);
  const agent = choice?.agent ?? null;
  const chosenAgent = agents.find((entry) => entry.id === agent);
  const unable = automation && chosenAgent?.tools === false;
  const able = agents.find((entry) => canRun(entry) && entry.tools !== false);
  const offersModels = chosenAgent?.capabilities.models ?? false;
  const { list: models, reload: reloadModels } = useModelsOf(source, chosenAgent, preset);
  const wanted = offersModels ? (choice?.model ?? null) : null;
  const modelEntry = findModel(models, wanted);
  const listed = models.status === "listed" || (models.status === "failed" && !!source.forMachine);
  const model = listed ? (modelEntry?.id ?? null) : wanted;
  const level = listed ? keptLevel(modelEntry, choice?.level ?? null) : (choice?.level ?? null);
  const { mode, note: modeNote } = modeToStart(
    picked.mode,
    chosenProject?.startMode ?? state?.settings?.defaultPermissionMode ?? null,
    chosenAgent ?? { name: "", modes: null },
  );
  const unpermitted = mode === null ? modeNote : null;
  const field = useRef<HTMLTextAreaElement>(null);
  const draft = source.forMachine ? text : rememberedDraft;
  const message = messageText(draft);
  const running = modelEntry ?? (wanted === null ? defaultModel(models) : undefined);
  const place = target?.name ?? "this connection";
  const modelNote = carried.model
    ? carriedText(
        carried.model,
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
  const comparison = comparisonsFor(inputs);
  const compared = useSyncExternalStore(comparison.subscribe, comparison.selected);
  const selected = automation ? null : compared;
  const supportsComparison = !automation && hasFeature(connection, modelComparisonFeature);
  const permission = mode ?? "ask";
  const comparisonProblem = !selected
    ? undefined
    : !supportsComparison || !live || !ready(connection)
      ? "Choose one connected computer that supports model comparison."
      : chips.length
        ? "Only text can be shared across models. Remove attachments to compare."
        : !project || withoutFolder
          ? "Choose a Git folder with a first commit to compare models."
          : selected.length < 2
            ? "Choose two to four models to compare."
            : undefined;
  const secretWarning = inputs.secrets.textProblem(draft, withExcerpts(excerpts, message));
  const reason =
    comparisonProblem ??
    secretWarning ??
    inputs.secrets.problem(connection, !!automation) ??
    (archivedDraft ? archivedFolderText : undefined) ??
    offline ??
    (needsAgent ? enableAgent : undefined) ??
    (unable ? `${chosenAgent.name} cannot make automations` : undefined) ??
    unpermitted ??
    blockedBy(chips, chosenAgent && { ...chosenAgent.capabilities, audio: hears }, source);
  const deafChip = hears ? undefined : chips.find((chip) => chip.file.kind === "audio");
  const tree = useWorktreeChoice(
    withoutFolder ? null : project,
    starting,
    from && from.project === project ? (proposedBase ?? null) : undefined,
    !!selected,
  );
  const optionKey = JSON.stringify([machine, project, agent]);
  const [selection, selectOptions] = useState<{
    key: string;
    model: string | null;
    items: import("@whaleshark/protocol").AcpSelection;
  }>();
  const acpOptions = selection?.key === optionKey ? selection.items : undefined;
  const fast = !!(choice?.fast && modelEntry?.fast);
  const ultracode = agent === "claudecode" && !!prepared.ultracode;
  const [custom, setCustom] = useState<{ scope: string; id?: string }>();
  const [windowChoice, setWindowChoice] = useState<{ scope: string; model: string; id: string }>();
  const scope = JSON.stringify([machine, project]);
  const options = agent === "copilot" && hasFeature(connection, copilotOptionsFeature);
  const copilotAgent = options && custom?.scope === scope ? custom.id : undefined;
  const windowModel = options && (!copilotAgent || model !== null) ? running : undefined;
  const windows =
    windowModel?.contextTiers && new Set(windowModel.contextTiers.map((t) => t.tokens)).size > 1
      ? windowModel
      : undefined;
  const selectedTier = windows?.contextTiers?.find(
    (t) =>
      windowChoice?.scope === scope &&
      t.id === windowChoice.id &&
      windowChoice.model === windows.id,
  )?.id;
  const contextTier = selectedTier ?? (windows && preferredContextTier(windows)?.id);
  const retryInputs = useRetryInputs(
    withExcerpts(excerpts, draft),
    project,
    agent,
    mode,
    model,
    level,
    fast,
    ultracode,
    contextTier,
    selectedTier,
    copilotAgent,
    tree,
    chips,
    acpOptions,
  );
  const automatic = useAutomatic(source, state, project, retryInputs);
  const isAutomatic = !!automatic && !named && !automation && !from && !inputs.read().issue;
  const qualifies =
    live &&
    !serverDown &&
    !archivedDraft &&
    !isAutomatic &&
    !withoutFolder &&
    !!draft.trim() &&
    tree.ready &&
    hasFeature(connection, worktreePreparationFeature) &&
    (target?.settings ?? state?.settings)?.prepareWorktrees === true;
  const base = qualifies ? tree.worktree?.base : undefined;
  const preparation = useRef<{ id: string; sent: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!base || !project) return;
    const entry = { id: crypto.randomUUID(), sent: false };
    preparation.current = entry;
    void source.prepareWorktree(project, base, entry.id).catch(() => undefined);
    return () => {
      preparation.current = null;
      if (!entry.sent) void source.releaseWorktree(project, entry.id).catch(() => undefined);
    };
  }, [source, connection, inputs, project, base]);
  const [retry, setRetry] = useState<{
    seat: Seat;
    isAutomatic: boolean;
    retryInputs: readonly unknown[];
  } | null>(null);
  if (
    retry &&
    (retry.isAutomatic !== isAutomatic ||
      retryInputs.some((value, index) => value !== retry.retryInputs[index]))
  )
    setRetry(null);
  const isSeeking = !!automatic?.isSeeking;
  const stopWaiting = automatic?.stop;
  useLayoutEffect(() => {
    if (!isSeeking || !stopWaiting) return;
    const { revision } = inputs;
    return inputs.subscribe(() => {
      if (inputs.revision !== revision) stopWaiting();
    });
  }, [inputs, isSeeking, stopWaiting]);
  const dictating = !!activeRecording(inputs);
  const speaking = dictating || dictation?.kind === "recording";
  const sending = sendsWhenReady(dictation);
  const sendable = message !== "" || hasComment(excerpts) || usableChips(chips).length > 0;
  const startable =
    live &&
    (!selected || (!isAutomatic && !!tree.worktree)) &&
    (!source.forMachine || !offersModels || models.status !== "loading") &&
    (cloning
      ? !cloning.unknown &&
        !cloning.retrying &&
        cloning.job?.state !== "failed" &&
        cloning.job?.state !== "cancelled" &&
        !cloning.trust
      : project !== null && (withoutFolder || tree.ready)) &&
    !reason &&
    agent !== null &&
    !locked &&
    !pendingStart(inputs);
  const canStart = startable && !isSeeking && (sendable || speaking);
  const conversing = useConversationSession() === beforeSession;
  const startConversation = useStartConversation(beforeSession);
  const talks =
    !selected &&
    !destinationKey &&
    !!startConversation &&
    !!target &&
    startable &&
    !isSeeking &&
    !sendable &&
    !speaking &&
    !conversing;
  const chooseMachine = (id: string) => {
    automatic?.stop();
    const entry = project === null ? undefined : entryOf(state?.projects ?? [], project);
    const same = entry && projectOn(entry, id);
    chooseTarget(id, draftFor(newSessionKey, id).occupied || same?.archived ? undefined : same?.id);
    remember({ named: true });
  };
  const box: NewSessionBox = {
    origin: machine,
    inMemory: !source.forMachine,
    text: draft,
    automation,
    choice: tree.choice,
    leave: tree.letGoOfProposal,
  };
  const start = async (
    text: string,
    { again, inBackground }: { again?: Seat; inBackground?: boolean } = {},
  ): Promise<string | null> => {
    if (!startable || isSeeking || (source.forMachine && !ready(source.getConnection())))
      return reason ?? notReadyText;
    if (again && archivedDestination(again.source, again.request.project))
      return archivedFolderText;
    const sentText = automation ? automationRequest(text) : text;
    const problem = tooLong(sentText, excerpts);
    if (problem) {
      inputs.update({ failure: problem });
      return problem;
    }
    const now = inputs.read();
    const isShown =
      now.chips === chips &&
      now.excerpts === excerpts &&
      (source.forMachine ? now.text : getMemory().draft) === draft;
    if (inBackground && !isShown) return notReadyText;
    inputs.update({ failure: null });
    setRetry(null);
    const { revision } = inputs;
    let choices = acpOptions;
    if (!again && choices?.length && selection?.model !== model) {
      if (!hasFeature(connection, "acp-offers")) return notReadyText;
      const offered = await source.acpOffers({
        agent,
        model,
        target: withoutFolder || project === null ? undefined : { project },
      });
      if (!offered.ok) {
        inputs.update({ failure: offered.failure.message });
        return offered.failure.message;
      }
      choices = offeredChoices(offered.value.options, choices);
    }
    const first = {
      agent,
      ...(choices?.length && { acpOptions: choices }),
      text: withExcerpts(excerpts, sentText),
      ...(usableChips(chips).length && { attachments: readyFiles(chips).map((file) => file.id) }),
      mode,
      model,
      thinkingLevel: level,
      ...(fast && { fast }),
      ...(selectedTier && { contextTier: selectedTier }),
      ...(copilotAgent && { copilotAgent }),
      ...(ultracode && { ultracode }),
    };
    if (selected) {
      if (
        !isShown ||
        project === null ||
        !tree.worktree ||
        !isCurrentDraft(machine, newSessionKey, inputs)
      )
        return notReadyText;
      const sent = comparison.start(
        source,
        machine,
        draft,
        {
          key: newKey(),
          project,
          text: first.text,
          base: tree.worktree.base,
          choices: selected.map((row) => {
            const same = row.agent === agent && row.model === running?.id;
            return {
              agent: row.agent,
              model: row.model,
              mode: permission,
              ...(same && level && { thinkingLevel: level }),
              ...(same && fast && { fast }),
            };
          }),
        },
        selected,
      );
      return sent ? null : notReadyText;
    }
    if (cloning) {
      return isShown && waitForClone(cloning, { request: first, revision, text: draft })
        ? null
        : notReadyText;
    }
    if (project === null) return notReadyText;
    const written: StartRequest = again?.request ?? {
      ...first,
      project,
      ...(!withoutFolder &&
        tree.worktree && {
          worktree: {
            ...tree.worktree,
            ...(preparation.current &&
              !preparation.current.sent && { preparation: preparation.current.id }),
          },
        }),
    };
    const seat =
      again ?? (isAutomatic ? await automatic.find(written) : { source, request: written });
    if (
      seat === undefined ||
      !isCurrentDraft(machine, newSessionKey, inputs) ||
      inputs.revision !== revision
    )
      return notReadyText;
    const spoken = conversing && !sendable;
    if (spoken) inputs.update({ text, failure: null });
    if (typeof seat === "string") {
      inputs.update({ failure: seat });
      return seat;
    }
    const request =
      !again && contextTier && windows && seat.source.machineId === source.machineId
        ? { ...seat.request, model: windows.id, contextTier }
        : seat.request;
    if (archivedDestination(source, project, connection)) return archivedFolderText;
    if (preparation.current && request.worktree?.preparation === preparation.current.id)
      preparation.current.sent = true;
    if (inputs.secrets.busy || inputs.secrets.textProblem(text, request.text)) return notReadyText;
    if (inBackground && !inputs.secrets.values.length) {
      const computer = machineOf(seat.source.getConnection());
      const result = startInBackground(box, seat.source, request, computer, keepTried);
      void result?.then((stage) => {
        if (stage.state === "failed" && !stage.again) reload();
      });
      return result ? null : notReadyText;
    }
    const outcome = await startNewSession(
      seat.source,
      inputs.secrets.values.length ? { ...request, secrets: inputs.secrets.values } : request,
      keepTried,
      machine,
    );
    if (outcome?.outcome !== "not-started") return outcome ? null : notReadyText;
    const { code, message } = outcome.failure;
    if (tree.connection === source.getConnection()) {
      const unfetched = withoutFetching(request, outcome.failure);
      if (unfetched) {
        setRetry({
          isAutomatic,
          seat: { source: seat.source, request: unfetched },
          retryInputs: spoken ? retryInputs.with(0, withExcerpts(excerpts, text)) : retryInputs,
        });
      } else if (code === "branch_exists" || code === "invalid_branch") field.current?.focus();
      else reload();
    }
    return message;
  };

  const destination = [
    project,
    cloning?.id,
    agent,
    isAutomatic,
    tree.choice,
    tree.connection,
    selected,
    selected && permission,
  ] as const;
  const [due, setDue] = useState<{
    inputs: Draft;
    destination: typeof destination;
    inBackground: boolean;
  }>();
  const startDue = useRef(() => {});
  useEffect(() => {
    startDue.current = () => {
      if (!due) return;
      if (
        due.inputs !== inputs ||
        due.destination.some((value, index) => destination[index] !== value)
      )
        due.inputs.update({ failure: "The destination changed, so nothing was sent." });
      else if (startable && sendable && due.inBackground)
        void start(message, { inBackground: true });
      else if (startable && sendable) followManualStart(start(message));
      else inputs.update({ failure: `${notReadyText} Press Send again.` });
    };
  });
  useEffect(() => {
    if (due) startDue.current();
  }, [due]);
  const send = (inBackground = false) => {
    if (!canStart || agent === null) return;
    if (dictation && !micBusy(dictation)) inputs.update({ dictation: undefined });
    finishBeforeSend(inputs, agent, () => setDue({ inputs, destination, inBackground }));
  };
  const canSendNext = !destinationKey && canStart && !sending && !conversing;
  useLayoutEffect(() => {
    if (canSendNext && field.current) return registerSendNext(field.current, () => send(true));
  });
  const sendNext = commandById("session.sendNext");
  const offersCli =
    !destinationKey && !automation && live && hasFeature(connection, cliConversationsFeature);

  return (
    <div
      data-view="new-session"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto before:flex-1 before:content-['']"
    >
      <div
        data-column
        className="mx-auto flex w-full max-w-[712px] flex-none flex-col gap-5 px-4 pt-4"
      >
        <h1 className="text-center text-heading">
          {automation ? "What should run automatically?" : "What should your agent do?"}
        </h1>
        <div data-message-box="" className="flex flex-col">
          {source.forMachine && <DictationBar draft={inputs} bar={dictation} />}
          {conversing && (
            <NewConversationPanel
              waiting={isSeeking}
              agent={agent}
              project={project}
              start={async (said) => {
                if (!sendable) return start(said);
                keepWords(inputs, said, { failure: null });
                return "Check the message box before sending.";
              }}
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
              <ConnectionNotice hasData={false} otherwise={<WaitingForConnection />} />
            </div>
          )}
          <MessageField
            secretWarning={secretWarning}
            fieldRef={field}
            key={machine}
            draft={inputs}
            withoutFolder={withoutFolder}
            offerModel={model}
            offerName={chosenAgent?.name}
            agent={chosenAgent?.id}
            capabilities={chosenAgent?.capabilities ?? noCapabilities}
            target={project && !withoutFolder ? { project } : null}
            focusKey={newSessionKey}
            value={draft}
            onChange={(next, files) => {
              if (!source.forMachine) {
                clearNewSessionAttachments(next ? inputs : undefined);
                inputs.secrets.follow(next);
                remember({ draft: next });
              }
              inputs.update({
                ...(source.forMachine ? { text: next } : { insertion: undefined }),
                chips: files ?? inputs.read().chips,
                failure: null,
              });
            }}
            onSend={() => send()}
            folderPlace={{
              Dialog: FolderDialog,
              start: () => (tree.worktree ? undefined : chosenProject?.path),
              refusal: isAutomatic ? "Choose a computer first" : undefined,
            }}
            placeholder={
              automation ? "Say what to do, and when" : "Describe a task or ask a question"
            }
            readOnly={
              locked ||
              isSeeking ||
              (!!source.forMachine && !target) ||
              (dictation?.kind === "recording" && sending)
            }
            offline={offline}
            action={
              <>
                {live && (
                  <ComposerPicker
                    comparison={
                      supportsComparison
                        ? {
                            rows: selected,
                            set: (rows) => {
                              comparison.select(rows);
                              if (rows && isAutomatic) remember({ named: true });
                            },
                          }
                        : undefined
                    }
                    project={project && !withoutFolder ? project : undefined}
                    acpOptions={acpOptions}
                    pickOptions={(items) => selectOptions({ key: optionKey, model, items })}
                    register={registerAgentPicker}
                    key={machine}
                    list={list}
                    agent={chosenAgent}
                    models={models}
                    model={model}
                    level={level}
                    mode={mode}
                    fast={fast}
                    copilot={
                      options
                        ? {
                            tier: contextTier,
                            agent: copilotAgent,
                            project: withoutFolder ? undefined : (project ?? undefined),
                            chooseAgent: (id) => setCustom({ scope, id }),
                            chooseTier: (id, selected) => {
                              setWindowChoice({ scope, model: selected, id });
                              if (model !== selected)
                                pickModel(
                                  { agent: "copilot", model: selected, level, fast: false },
                                  state?.settings,
                                  chosenProject,
                                );
                            },
                          }
                        : undefined
                    }
                    draftModels={prepared.models}
                    onPick={({ agent: id, ...next }) => {
                      const name =
                        (id === agent ? findModel(models, next.model)?.name : undefined) ??
                        (next.model === null
                          ? agents.find((entry) => entry.id === id)?.name
                          : undefined);
                      pickModel(
                        { agent: id, ...next, ...(name && { name }) },
                        state?.settings,
                        chosenProject,
                      );
                    }}
                    onPickMode={(mode) => pickMode(mode, state?.settings, chosenProject)}
                    ultracode={!selected && ultracode}
                    toggleUltracode={
                      selected
                        ? undefined
                        : () => remember({ prepared: { ...prepared, ultracode: !ultracode } })
                    }
                    disabled={locked}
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
                    disabled={!live || locked || isSeeking || conversing}
                  />
                )}
                {canSendNext && (
                  <Menu
                    align="end"
                    wide
                    finalFocus={() => field.current ?? false}
                    trigger={<IconButton label="Send options" icon={<ChevronDown />} />}
                  >
                    <MenuItem icon={<ArrowUp />} hint={sendKey} onClick={() => send()}>
                      Send
                    </MenuItem>
                    <MenuItem
                      icon={<ArrowRight />}
                      hint={sendNext.shortcut}
                      onClick={() => send(true)}
                    >
                      Send and start another
                    </MenuItem>
                  </Menu>
                )}
                <EndButton
                  sendKey={sendKey}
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
          {cloning && <CloneStrip item={cloning} focus={() => field.current?.focus()} />}
          <div role="status" className="px-3 pt-2 text-small text-muted empty:hidden">
            {needsAgent && (
              <div className="flex flex-wrap items-center gap-2">
                {enableAgent}
                <Button
                  size="small"
                  onClick={() =>
                    showProject(
                      needsAgent.id,
                      picked.model?.agent ??
                        needsAgent.startAgent?.agent ??
                        state?.settings?.newSessionAgent?.agent ??
                        "*",
                    )
                  }
                >
                  Choose folder agents
                </Button>
              </div>
            )}
            {starting ? (creating ? "Creating the worktree…" : "Starting the session") : null}
            {isSeeking && (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  {automatic.place === null
                    ? "Choosing the computer with the most room"
                    : `All computers are full. The session starts when one has room. Place in line: ${automatic.place}`}
                </span>
                <Button size="small" onClick={automatic.stop}>
                  Stop waiting
                </Button>
              </span>
            )}
            {retry && !archivedDestination(retry.seat.source, retry.seat.request.project) && (
              <Button
                disabled={!startable || speaking}
                onClick={() => followManualStart(start(message, { again: retry.seat }))}
              >
                Start without fetching
              </Button>
            )}
          </div>
          {selected && (
            <div className="flex flex-wrap items-center gap-2 px-3 text-small">
              <Button size="small" onClick={() => comparison.select(null)}>
                Use one model
              </Button>
              <span>Permissions · {modeName(permission)}</span>
              {(comparisonProblem || isAutomatic || (!tree.ready && !tree.bases)) && (
                <span role="status">
                  {comparisonProblem ??
                    (isAutomatic
                      ? "Choose one connected computer."
                      : "Comparison requires a Git folder with a usable base.")}
                </span>
              )}
            </div>
          )}
          {archivedDraft && (
            <p role="alert" className="px-3 pt-2 text-small text-error">
              {archivedFolderText}
            </p>
          )}
          <div className="session-options flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pt-2">
            {destinationKey && (
              <>
                <span aria-label="Incoming folder">
                  {cloning?.name ?? "Waiting for the original computer"}
                </span>
                {(!source.forMachine || cloning?.waiting) && <span>{place}</span>}
              </>
            )}
            {!cloning?.waiting && (
              <>
                {(live || project !== null) && (projects.length > 0 || offersNoFolder) && (
                  <div className="@container w-56 max-w-full min-w-0">
                    <Select
                      aria-label="Folder"
                      placeholder={destinationKey ? "Change folder" : "Choose a folder"}
                      icon={
                        chosenProject && (
                          <ProjectIcon own project={chosenProject.id} name={chosenProject.name} />
                        )
                      }
                      items={[
                        ...projects.map((entry) => ({
                          value: entry.id,
                          label: entry.name,
                          icon: <ProjectIcon own project={entry.id} name={entry.name} />,
                        })),
                        {
                          value: addsProject,
                          label: "Add a folder…",
                          icon: <FolderPlus />,
                        },
                        ...(offersNoFolder
                          ? [{ value: none, label: "No folder", icon: <MessageSquare /> }]
                          : []),
                      ]}
                      disabled={starting || !live}
                      value={project}
                      onValueChange={(id) =>
                        id === addsProject
                          ? openAddProject("elsewhere", target?.id)
                          : remember({ project: id })
                      }
                    />
                  </div>
                )}
                <MachineChoice
                  compact
                  automatic={
                    automatic && {
                      isOn: isAutomatic,
                      onChoose: () => remember({ named: false }),
                    }
                  }
                  onChoose={chooseMachine}
                />
                {source.forMachine && !target ? (
                  <p className="px-3 text-small text-muted">
                    Choose a connection to start a session.
                  </p>
                ) : !live || withoutFolder ? null : projects.length === 0 ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 text-small text-muted">
                    <span>
                      {target
                        ? "Add a folder on " + inSentence(target.name) + " to start a session"
                        : "Add a folder to start a session"}
                    </span>
                    <Button onClick={() => openAddProject("elsewhere", target?.id)}>
                      Add folder
                    </Button>
                  </div>
                ) : (
                  !destinationKey && tree.controls
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div
        className={cx(
          "mx-auto min-h-0 w-full max-w-[712px] flex-1 px-4",
          offersCli ? "basis-13" : "basis-4",
        )}
      >
        <div className="flex flex-col pb-4">
          {!automation && (
            <ComparisonRows
              draft={inputs}
              source={source}
              machine={machine}
              connected={supportsComparison && live}
            />
          )}
          <StartRows
            box={box}
            blocked={
              locked || isSeeking
                ? "The message in the box is being sent"
                : micBusy(dictation)
                  ? "Finish dictating first"
                  : undefined
            }
            focusBox={() => field.current?.focus()}
          />
          {offersCli && (
            <div className="pt-2 text-center text-muted">
              <Button
                variant="quiet"
                size="small"
                disabled={starting}
                onClick={() => openCli(source, chosenProject?.path)}
              >
                Continue from the command line
              </Button>
            </div>
          )}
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
                      carried: { ...carried, model: { agent: able.id, model: null, level: null } },
                      prepared: { ...prepared, model: true },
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
    if (machineId && machineId !== newMachine()) chooseTarget(machineId);
  }, [machineId]);
  useBox(draft, field, openMachine);
  useEscapeToCancel(draft);
  return (
    <DictationControls
      bar={draft.read().dictation}
      records={recordsAsIs}
      disabled={disabled}
      onPress={toggleDictation}
    />
  );
}
