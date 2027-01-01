import {
  defaultMissionRules,
  defaultMissionSessions,
  missionLimits,
  missionLookFor,
  type MissionAgent,
} from "@whaleshark/protocol";
import { ChevronRight, LoaderCircle } from "lucide-react";
import {
  Activity,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { focusComposer } from "../composer";
import { useOrderedFolders } from "../folder-pins";
import { showView } from "../history";
import { inSentence, useMachineName } from "../machines";
import { useAgentName, useModelName } from "../new-session";
import { isPermissionMode, modeItems, type PermissionMode } from "../permissions";
import { FieldError, Line } from "../schedules";
import { useIsSending } from "../session-move";
import { SourceProvider, splitId, useSource, useSourceState } from "../sessions";
import { focusAfterNewProject } from "../shell";
import { Button } from "../ui/Button";
import { cx, fieldLook } from "../ui/classes";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Select";
import { useCall } from "./act";
import { coordinatorOf, whenListed } from "./acts";
import { AddContext, filesTooOld, noContext, type Context } from "./AddContext";
import { agentIn, AgentLine, coordinatorProblem, unable, useStartingAgent } from "./AgentLine";
import { DiscardQuestion } from "./DiscardQuestion";
import { filesOf, FormFiles, useFormFiles } from "./form-files";
import {
  check,
  focusProblem,
  GoalField,
  NameField,
  without,
  wrongLook,
  type Problems,
} from "./Fields";
import type { Look } from "./IconPicker";
import { adderOf } from "./library-add";
import { movableSessions } from "./move-in/movable";
import { moverOf } from "./move-in/mover";
import { Failure } from "./rows";
import { WorkFields, type Work } from "./WorkFields";

interface Draft {
  title: string;
  goal: string;
  /** Null while it follows the name. */
  look: Look | null;
  context: Context;
  /** Whether the person took a folder out, so that none is filled in again. */
  tookOut: boolean;
  coordinator: MissionAgent | null;
  work: Work;
  mode: PermissionMode | undefined;
  rules: string;
}

const emptyDraft: Draft = {
  title: "",
  goal: "",
  look: null,
  context: noContext,
  tookOut: false,
  coordinator: null,
  work: { worker: null, maxSessions: defaultMissionSessions, endless: false },
  mode: undefined,
  rules: defaultMissionRules,
};

const isSame = (one: MissionAgent | null, other: MissionAgent | null) =>
  one === null ||
  (one.agent === other?.agent &&
    one.model === other.model &&
    one.thinkingLevel === other.thinkingLevel);

/** Whether the person would lose something. */
const holdsSomething = (
  { title, goal, look, context, coordinator, work, mode, rules }: Draft,
  starting: MissionAgent | null,
) =>
  title !== "" ||
  goal !== "" ||
  !!(look?.icon || look?.color) ||
  context.folders.length + context.clones.length + context.sessions.length > 0 ||
  !isSame(coordinator, starting) ||
  !isSame(work.worker, starting) ||
  work.maxSessions !== defaultMissionSessions ||
  mode !== undefined ||
  rules !== defaultMissionRules;

export function NewMission({
  machine,
  isHidden,
  onComputer,
  machines,
  onClose,
}: {
  machine: string;
  isHidden: boolean;
  onComputer: (machine: string) => void;
  /** The computers that can have a project. */
  machines: readonly string[];
  onClose: () => void;
}) {
  const source = useSource();
  const [draft, setDraft] = useState(emptyDraft);
  const [files] = useState(() => new FormFiles());
  useEffect(() => files.stop, [files]);
  const known = useSourceState()?.machines ?? [];
  const computers = machines.includes(machine) ? machines : [machine, ...machines];
  const scope = source.forMachine?.(machine) ?? source;
  const dialog = (
    <SourceProvider source={scope}>
      <NewMissionDialog
        key={machine}
        machine={machine}
        computers={
          computers.length > 1
            ? computers.map((id) => ({
                value: id,
                label: known.find((one) => one.id === id)?.name ?? id,
              }))
            : []
        }
        draft={draft}
        setDraft={setDraft}
        files={files}
        onComputer={(id) => {
          files.setAwaited(false);
          setDraft((before) => ({
            ...before,
            context: { ...before.context, folders: [], clones: [], sessions: [] },
            tookOut: false,
            coordinator: null,
            work: { ...before.work, worker: null },
            mode: undefined,
          }));
          onComputer(id);
        }}
        onClose={onClose}
      />
    </SourceProvider>
  );
  return <Activity mode={isHidden ? "hidden" : "visible"}>{dialog}</Activity>;
}

/** The model of the coordinator, or its agent when that chooses the model. */
function LeaderName({ leader }: { leader: MissionAgent }) {
  const source = useSource();
  const agent = useAgentName(source, leader.agent);
  const model = useModelName(source, leader.agent, leader.model, null);
  return leader.model === null ? agent : model;
}

function NewMissionDialog({
  draft,
  setDraft,
  files,
  machine,
  computers,
  onComputer,
  onClose,
}: {
  machine: string;
  draft: Draft;
  setDraft: (change: SetStateAction<Draft>) => void;
  files: FormFiles;
  computers: { value: string; label: string }[];
  onComputer: (machine: string) => void;
  onClose: () => void;
}) {
  const source = useSource();
  const state = useOrderedFolders();
  const projects =
    state?.projects.filter(
      (row) => !row.withoutFolder && (!source.forMachine || row.machine === machine),
    ) ?? [];
  const computer = inSentence(useMachineName() ?? "this computer");
  const [more, setMore] = useState(false);
  const [problems, report] = useState<Problems>({});
  const [isAsking, setAsking] = useState(false);
  const [isRefused, setRefused] = useState(false);
  const [doing, setDoing] = useState<"waits" | "creates">();
  const isCreating = useRef(false);
  const isDone = useRef(false);
  const moreId = useId();
  const form = useRef<HTMLFieldSetElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const lastField = useRef<HTMLElement>(null);
  const store = source.missions;
  const snapshot = store?.snapshot();
  const takesFiles = snapshot?.hasLibrary ?? false;
  const { rows, isReading, isAwaited } = useFormFiles(files);
  const isAway = snapshot?.connection === undefined;
  const isShort = snapshot?.takesOnlyNames ?? true;
  const hasLooks = snapshot?.hasLooks ?? false;
  const isSending = useIsSending();
  const movable = snapshot?.movesSessions
    ? movableSessions(state?.sessions, machine, isSending)
    : [];
  const { failure, call } = useCall(store);

  const { title, goal, context, work, mode, rules } = draft;
  const only = !isShort && !draft.tookOut && projects.length === 1 ? [projects[0]!.id] : [];
  const folders = context.folders.length ? context.folders : only;
  const from = useStartingAgent("missions", folders[0]);
  const hasGoal = goal.trim() !== "";
  const look = draft.look ?? missionLookFor(title);
  const leads = draft.coordinator ?? from.starting;
  const works = work.worker ?? from.starting;
  const leader = agentIn(from, leads);

  const change = (next: Partial<Draft>, field?: keyof Problems) => {
    setDraft((before) => ({ ...before, ...next }));
    if (field) report((before) => without(before, field));
  };

  function show(found: Problems) {
    flushSync(() => {
      report(found);
      if (found.coordinator || found.worker || found.rules) setMore(true);
    });
    focusProblem(form.current, found);
  }

  function agentProblems(): Problems {
    const lead = coordinatorProblem(
      leader,
      mode,
      projects.find((project) => project.id === folders[0])?.startMode ??
        state?.settings?.defaultPermissionMode ??
        null,
    );
    const worker = unable(agentIn(from, works), false);
    return { ...(lead && { coordinator: lead }), ...(worker && { worker }) };
  }

  async function create() {
    if (isCreating.current || isAsking) return;
    if (rows.length > 0 && !takesFiles) return show({ files: filesTooOld });
    const found: Problems = {
      ...check({ title, goal, folders }, { goal: !isShort, folder: !isShort }),
      ...(context.clones.length > 0 && {
        clones: "Wait until it is here, or take it out of the list.",
      }),
      ...(Array.from(rules).length > missionLimits.rules && { rules: "The rules are too long." }),
    };
    if (Object.keys(found).length) return show(found);
    if (isAway) return setRefused(true);
    if (isReading) return files.setAwaited(true);
    if (from.list.status === "loading") return setDoing("waits");
    const lacking = agentProblems();
    if (Object.keys(lacking).length || !leads || !works) {
      setDoing(undefined);
      return show(lacking);
    }
    isCreating.current = true;
    setDoing("creates");
    const chosen = filesOf(rows);
    const made = await call("missions.create", {
      title: title.trim(),
      icon: look.icon,
      ...(hasLooks && look.color && { color: look.color }),
      ...(hasGoal && { goal: goal.trim(), endless: work.endless }),
      ...(folders.length && {
        folders: folders.map((id) => (source.forMachine ? splitId(id)!.id : id)),
      }),
      coordinator: leads,
      worker: works,
      maxSessions: work.maxSessions,
      rules,
      ...(mode && { mode }),
      ...(chosen.length && { files: chosen.length }),
    });
    if (!made) {
      isCreating.current = false;
      flushSync(() => setDoing(undefined));
      lastField.current?.focus();
      return;
    }
    const { id, session } = made.mission;
    if (chosen.length)
      adderOf(store!, id).add({
        source,
        folder: "",
        chosen: () => ({ files: chosen, leftOut: 0, folders: new Map(), notAdded: [] }),
      });
    await whenListed(
      source,
      () =>
        !!store?.snapshot().rows.get(id)?.data.session && !!coordinatorOf(source, machine, session),
      store,
    );
    isDone.current = true;
    onClose();
    showView({ kind: "mission", machine, id });
    if (session) focusComposer(source.forMachine ? `${machine}/${session}` : session, "end");
    if (store) moverOf(store, id).move(context.sessions);
  }

  const goOn = useEffectEvent(() => void create());
  const canGoOn = isAwaited ? !isReading : doing === "waits" && from.list.status !== "loading";
  useEffect(() => {
    if (!canGoOn) return;
    setDoing(undefined);
    files.setAwaited(false);
    goOn();
  }, [canGoOn, files]);

  function onKeyDown(event: KeyboardEvent<HTMLFieldSetElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.altKey) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    const isAlone = !event.ctrlKey && !event.metaKey && !event.shiftKey;
    if (isAlone && event.target !== titleField.current) return;
    if (!isAlone && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    void create();
  }

  function leave() {
    if (isCreating.current) return;
    if (isAwaited) files.setAwaited(false);
    setDoing(undefined);
    if (rows.length > 0 || isReading || holdsSomething(draft, from.starting)) setAsking(true);
    else onClose();
  }

  const isBusy = doing !== undefined || isAwaited;

  return (
    <Dialog
      open
      title="New project"
      initialFocus={titleField}
      finalFocus={() => !isDone.current && focusAfterNewProject()}
      onOpenChange={(next) => !next && leave()}
      footer={
        <>
          <Button variant="quiet" onClick={leave}>
            Cancel
          </Button>
          <Button
            variant="primary"
            aria-disabled={isBusy || undefined}
            icon={isBusy && <LoaderCircle aria-hidden className="motion-safe:animate-spin" />}
            onClick={() => void create()}
          >
            {isBusy ? "Creating…" : "Create project"}
          </Button>
        </>
      }
    >
      <fieldset
        ref={form}
        disabled={doing !== undefined}
        className="flex min-w-0 flex-col gap-4"
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          if (event.currentTarget.contains(event.target)) lastField.current = event.target;
        }}
      >
        {computers.length > 0 && (
          <Line label="Computer">
            <Select
              aria-label="Computer"
              className="w-auto! max-w-72!"
              items={computers}
              value={machine}
              onValueChange={onComputer}
            />
          </Line>
        )}
        <NameField
          title={title}
          look={look}
          hasColours={hasLooks}
          error={problems.title}
          fieldRef={titleField}
          onTitle={(next) => change({ title: next }, "title")}
          onLook={(next) => change({ look: { ...look, ...next } })}
        />
        <GoalField
          goal={goal}
          isOptional={isShort}
          error={problems.goal}
          onGoal={(next) => change({ goal: next }, "goal")}
        />
        <AddContext
          value={{ ...context, folders }}
          filledIn={context.folders.length ? undefined : only[0]}
          projects={projects}
          movable={movable}
          error={problems.folders}
          cloneError={problems.clones}
          isOptional={isShort}
          files={files}
          takesFiles={takesFiles}
          isBusy={isBusy || isAsking}
          onDropped={() => titleField.current?.focus()}
          onChange={(next) => {
            setDraft((before) => {
              const { folders: own } = before.context;
              const shown = { ...before.context, folders: own.length ? own : only };
              const context = next(shown);
              const { folders, clones } = context;
              return {
                ...before,
                context:
                  folders === shown.folders && clones === shown.clones
                    ? { ...context, folders: own }
                    : context,
                tookOut: before.tookOut || folders.length < shown.folders.length,
              };
            });
            report((before) => without(without(before, "folders"), "clones"));
          }}
        />
        <div className="flex flex-col gap-2">
          <div className="flex min-w-0 items-center justify-between gap-3">
            <button
              type="button"
              aria-expanded={more}
              aria-controls={moreId}
              aria-describedby={`${moreId}-short`}
              className="-ml-1 flex shrink-0 items-center gap-1.5 rounded-row pr-1.5 text-muted hover:text-primary"
              onClick={() => setMore(!more)}
            >
              <ChevronRight
                aria-hidden
                className={cx("size-4 stroke-[1.75] transition-transform", more && "rotate-90")}
              />
              Models, limits and rules
            </button>
            <span
              id={`${moreId}-short`}
              className="flex min-w-0 gap-1 text-small whitespace-nowrap text-muted"
            >
              {leads && (
                <span className="truncate">
                  <LeaderName leader={leads} />
                </span>
              )}
              <span className="shrink-0">
                {leads && " · "}
                {work.maxSessions} at once
              </span>
            </span>
          </div>
          <div id={moreId} hidden={!more} className={more ? "flex flex-col gap-2" : undefined}>
            <div data-field="coordinator">
              <AgentLine
                label="Model of the coordinator"
                hint={
                  leader?.tools && (leader.id === "grok" || leader.id === "copilot")
                    ? "Project tools are available once the agent confirms its permissions."
                    : undefined
                }
                from={from}
                value={leads}
                error={problems.coordinator}
                onChange={(next) => change({ coordinator: next }, "coordinator")}
              />
            </div>
            <WorkFields
              value={{ ...work, worker: works }}
              hasGoal={hasGoal}
              from={from}
              error={problems.worker}
              onChange={(next) =>
                change({ work: { ...work, ...next } }, next.worker ? "worker" : undefined)
              }
            />
            <Line label="Permissions" hint="No session of it may do more">
              <Select
                aria-label="Permissions"
                className="w-auto! max-w-72!"
                items={[{ value: "", label: "Default" }, ...modeItems(leader?.modes ?? [])]}
                value={mode ?? ""}
                onValueChange={(next) =>
                  change({ mode: isPermissionMode(next) ? next : undefined }, "coordinator")
                }
              />
            </Line>
            <label className="flex flex-col gap-1.5">
              Rules
              <textarea
                data-field="rules"
                aria-invalid={problems.rules ? true : undefined}
                className={cx(
                  fieldLook,
                  wrongLook,
                  "field-sizing-content max-h-80 min-h-28 w-full resize-y px-3 py-2",
                )}
                value={rules}
                onChange={(event) => change({ rules: event.target.value }, "rules")}
              />
            </label>
            <FieldError error={problems.rules} />
          </div>
        </div>
        <Failure>
          {isRefused && isAway
            ? `Nothing was sent, because ${computer} is not connected.`
            : failure}
        </Failure>
      </fieldset>
      {isAsking && (
        <DiscardQuestion
          finalFocus={() => lastField.current ?? true}
          onKeep={() => setAsking(false)}
          onDiscard={onClose}
        />
      )}
    </Dialog>
  );
}
