import { useOrderedFolders } from "../folder-pins";
import { folderAgentsFeature, type Schedule } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { defaultModel, findModel, keptLevel, chosenModel } from "../agent-line/choices";
import { knownAgent, useOfferedAgents, useListAgentsWhenShown } from "../new-session/agents";
import { canRun, startingAgent } from "../new-session/choose";
import { ComposerPicker } from "../new-session/ComposerPicker";
import { memoryFor, newMachine, pickedIn } from "../new-session/memory";
import { useModelsOf, usePreset } from "../new-session/starting";
import { offered } from "../new-session/WorktreeChoice";
import { modeItems, modeName, isPermissionMode, type PermissionMode } from "../permissions";
import { useSavedSetting } from "../saved-settings";
import { ProjectIcon } from "../projects/ProjectIcon";
import {
  hasFeature,
  useConnection,
  useSource,
  type Session,
  useSessionReference,
  type Base,
  splitId,
  displayTitle,
  ownSessions,
} from "../sessions";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx, fieldLook } from "../ui/classes";
import { Input } from "../ui/Input";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { firstCommit } from "../git";
import { BasePicker, BasesStatus, needsFirstCommit, useBases } from "../worktrees/Bases";
import { check, localZone, preserve, type Definition, type Field, type Time } from "./form";
import { whole } from "./Links";
import { hidden, ScriptText } from "./Script";
import { FieldError, Line, Part } from "./EditorParts";
import { nameFrom, readSentence } from "./sentence";
import { Timing } from "./TimingFields";
import { blankTime, choose, readNote, timeFrom, type Chosen } from "./written";
import { oldScriptAdvice } from "./source";
import { TooOld } from "../connection";

/** What a new automation starts with, from a template or a copy. */
export interface Draft {
  name: string;
  prompt: string;
  time: Time;
  target: "new" | "self";
  worktree: boolean;
  script?: string;
  /** What a copy runs as, kept whole while it is not changed. */
  from?: Schedule["target"];
}

/** Where an automation runs, as chosen so far. What is undefined follows the computer. */
interface Target {
  kind: "new" | "self";
  session?: string | undefined;
  project?: string | undefined;
  agent?: string | undefined;
  mode?: PermissionMode | undefined;
  model: string | null;
  level: string | null;
  fast: boolean;
  worktree?: boolean | undefined;
  base?: Base | undefined;
  fetch?: boolean | undefined;
  hint: string;
  fresh: boolean;
  joins: boolean;
}

/** What the person changed in the form. */
export interface Written {
  name?: string;
  enabled?: boolean;
  prompt?: string;
  time?: Chosen;
  target?: Partial<Target>;
  script?: string;
  useScript?: boolean;
}

type Place = Field | "runs" | "project" | "agent" | "mode" | "worktree";
interface Problem {
  field: Place;
  message: string;
}

const promptLimit = 8000;

const scriptRule =
  "Exit 0 runs the automation with the script's output added to the prompt. Exit 1 skips this run. Anything else counts as failed.";

const inLine = "w-auto! max-w-72!";
/** What stands under More, so that a problem there opens it. */
const underMore = new Set<Place>(["script"]);

const waysOf = {
  goesOn: "The agent remembers the runs before.",
  fresh: "A new agent without the earlier conversation, which you can still read.",
  waits: "Sent when the agent has finished.",
  joins: "Given to the agent in the middle of its work, except while it waits for your answer.",
};

/** How a message reaches the one session. What a server without these choices does is not shown. */
function Ways({
  fresh,
  joins,
  deaf,
  aim,
}: Pick<Target, "fresh" | "joins"> & {
  /** The name of the session's agent when it takes no messages while it works. */
  deaf: string | undefined;
  aim: (values: Partial<Target>) => void;
}) {
  const quiet = (text: string) => <p className="text-small text-muted">{text}</p>;
  return (
    <>
      <Line label="Each run" below={quiet(fresh ? waysOf.fresh : waysOf.goesOn)}>
        <SegmentedControl
          aria-label="Each run"
          options={[
            { value: "goes-on", label: "Goes on" },
            { value: "fresh", label: "Starts fresh" },
          ]}
          value={fresh ? "fresh" : "goes-on"}
          onValueChange={(value) => aim({ fresh: value === "fresh" })}
        />
      </Line>
      {!fresh && (
        <Line
          label="While the agent works"
          below={quiet(
            !joins
              ? waysOf.waits
              : deaf === undefined
                ? waysOf.joins
                : `${deaf} takes no messages while it works, so this one waits until it has finished.`,
          )}
        >
          <SegmentedControl
            aria-label="While the agent works"
            options={[
              { value: "wait", label: "Wait" },
              { value: "join", label: "Join in" },
            ]}
            value={joins ? "join" : "wait"}
            onValueChange={(value) => aim({ joins: value === "join" })}
          />
        </Line>
      )}
    </>
  );
}

/** What the person did not change shows `original`, also when that is replaced. */
export function Editor({
  original,
  draft,
  written: earlier,
  onTouch,
  save,
  cancel,
  disabled,
  saving,
}: {
  original?: Schedule;
  draft?: Draft;
  /** What was already changed when the form opens. */
  written?: Written;
  onTouch?: (values: Written) => void;
  save: (value: Definition) => void;
  cancel?: () => void;
  disabled: boolean;
  saving?: boolean;
}) {
  const source = useSource();
  const state = useOrderedFolders();
  const creator =
    original?.createdBy.kind === "agent" ? whole(source, original.createdBy.session) : undefined;
  useSessionReference(creator);
  const owner = state?.sessions.find((s) => s.id === creator);
  const here = (row: { machine: string }) => !source.forMachine || row.machine === source.machineId;
  const projects =
    state?.projects.filter(
      (p) => !p.withoutFolder && here(p) && (!creator || p.id === owner?.project),
    ) ?? [];
  function raw(key: string) {
    if (!source.forMachine) return key;
    const target = splitId(key);
    return target && target.machine === source.machineId ? target.id : "";
  }
  const memory = memoryFor(source.machineId ?? newMachine());
  const initial = original?.target ?? draft?.from;
  const start = initial?.kind === "new" ? initial : undefined;
  const [own, change] = useState<Written>(earlier ?? {});
  function edit(values: Written) {
    if (saving) return;
    onTouch?.(values);
    change((before) => ({ ...before, ...values }));
  }
  const name = own.name ?? original?.name ?? draft?.name ?? "";
  const enabled = own.enabled ?? original?.enabled ?? !draft;
  const prompt = own.prompt ?? original?.prompt ?? draft?.prompt ?? "";
  const reads = !original && !draft?.from;
  const written = useMemo(() => (reads ? readSentence(prompt) : undefined), [reads, prompt]);
  const [blank] = useState<Time>(blankTime);
  const startTime = original?.trigger.time ?? draft?.time ?? blank;
  const { time, read } = timeFrom(startTime, written, own.time);
  const intervalDueAt =
    original?.enabled &&
    startTime.kind === "every" &&
    time.kind === "every" &&
    time.minutes === startTime.minutes
      ? original.nextDueAt
      : null;
  const setTime = (next: Time) => edit({ time: choose(own.time, time, next, !!original) });
  const suggested = prompt.trim() && nameFrom(prompt, written);
  const deliveries = source.schedules?.snapshot().deliveries ?? false;
  const before = initial?.kind === "self" ? initial.delivery : undefined;
  const saved = initial?.kind === "self" ? whole(source, initial.session) : undefined;
  const offerable = creator ? [creator] : [...ownSessions(state?.sessions).map((s) => s.id), saved];
  const supportsFolderAgents = hasFeature(useConnection(), folderAgentsFeature);
  const blocked = (s: Session) =>
    supportsFolderAgents &&
    state?.projects.find((p) => p.id === s.project && !p.withoutFolder)?.agentOverrides?.[
      s.agent
    ] === false;
  const sessions =
    state?.sessions.filter(
      (s) =>
        here(s) && !s.parent && s.archivedAt === null && offerable.includes(s.id) && !blocked(s),
    ) ?? [];
  const place: Target = {
    kind: initial?.kind ?? draft?.target ?? "new",
    session: saved,
    project: start ? whole(source, start.project) : undefined,
    agent: start?.agent,
    mode: start?.mode,
    model: start?.model ? chosenModel(start.agent, start.model) : null,
    level: start?.thinkingLevel ?? null,
    fast: !!start?.fast,
    worktree: start ? !!start.worktree : draft?.worktree,
    base: start?.worktree?.base,
    hint: start?.worktree?.hint ?? "",
    fresh: before === "fresh",
    joins: before === "steer",
    ...own.target,
  };
  const aim = (values: Partial<Target>) => edit({ target: { ...own.target, ...values } });
  const { kind, mode, hint, fresh, joins } = place;
  const lastProject = projects.find((p) => p.id === memory.project)?.id;
  const project = place.project ?? lastProject ?? projects[0]?.id;
  const chosenProject = projects.find((p) => p.id === project);
  useSessionReference(saved === creator ? undefined : saved);
  const unavailableSession = state?.sessions.find(
    (s) => s.id === place.session && here(s) && (s.archivedAt !== null || blocked(s)),
  );
  const sessionItems = sessions.map((s) => ({
    value: s.id,
    label: displayTitle(s.title),
    disabled: false,
  }));
  if (unavailableSession)
    sessionItems.push({
      value: unavailableSession.id,
      label:
        displayTitle(unavailableSession.title) +
        (unavailableSession.archivedAt !== null ? " (archived)" : " (agent off)"),
      disabled: true,
    });
  const session = place.session ?? sessions[0]?.id;
  const { list, reload } = useOfferedAgents(source, start?.agent, project);
  useListAgentsWhenShown(source, "schedules");
  const agents = list.status === "listed" ? list.agents : [];
  const listener = state?.sessions.find((s) => s.id === session)?.agent;
  const works = listener === undefined ? null : knownAgent(source, listener);
  const deaf = works?.capabilities.steer === false ? works.name : undefined;
  const preset = usePreset(
    source,
    list.status === "listed" ? list.agents : null,
    projects.find((row) => row.id === project)?.startAgent,
  );
  const unavailable =
    !!place.agent &&
    list.status === "listed" &&
    list.folder &&
    !agents.some((item) => item.id === place.agent);
  const set = !place.agent && !preset.problem && preset.agent ? preset.choice : null;
  const agent = unavailable
    ? undefined
    : (place.agent ?? set?.agent ?? startingAgent(agents, pickedIn(memory).model?.agent ?? null));
  const entry = agents.find((a) => a.id === agent);
  const models = useModelsOf(source, entry, preset, kind === "new");
  const model = set ? set.model : unavailable ? null : place.model;
  const found = model === null ? defaultModel(models.list) : findModel(models.list, model);
  const level = set ? keptLevel(found, set.level) : unavailable ? null : place.level;
  const fast = !!found?.fast && (set ? set.fast : !unavailable && place.fast);
  const sentModel = model ?? (level === null && !fast ? null : (found?.id ?? null));
  const {
    bases,
    failure,
    reload: retry,
  } = useBases(
    kind === "new" && projects.some((p) => p.id === project) ? (project ?? null) : null,
    "new-session",
  );
  const needsCommit = bases !== null && needsFirstCommit(bases);
  const worktree = place.worktree ?? (!needsCommit && bases?.defaults.worktreeByDefault) ?? false;
  const [fetchFirst] = useSavedSetting("newSession.fetchFirst");
  const initialBase = (value: Base | undefined) =>
    value?.kind === "remote" ? { ...value, fetch: fetchFirst } : value;
  const branch = place.base ?? initialBase(bases?.default);
  const base =
    branch?.kind === "remote" && place.fetch !== undefined
      ? { ...branch, fetch: place.fetch }
      : branch;
  const script = own.script ?? original?.check?.script ?? draft?.script ?? "";
  const useScript = own.useScript ?? (!!original?.check || !!draft?.script);
  const text = useScript ? preserve(script, original?.check?.script) : undefined;
  const [more, showMore] = useState(useScript);
  const moreId = useId();
  const [hinting, startHint] = useState(false);
  const [problem, report] = useState<Problem>();
  const errorOf = (field: Place) => (problem?.field === field ? problem.message : undefined);
  function fail(field: Place, message: string) {
    report({ field, message });
    if (underMore.has(field)) showMore(true);
  }
  function submit() {
    let target: Schedule["target"];
    if (initial && !own.target) target = initial;
    else if (kind === "self") {
      if (!session || !sessions.some((s) => s.id === session))
        return fail("runs", "Choose an available session.");
      const waits = original && before ? "queue" : undefined;
      const delivery = fresh ? "fresh" : joins ? "steer" : waits;
      target = { kind, session: raw(session), ...(deliveries && delivery && { delivery }) };
    } else {
      if (!project || !projects.some((p) => p.id === project))
        return fail("project", "Choose an available folder.");
      if (!entry || !canRun(entry)) return fail("agent", "Choose an available agent.");
      if (!creator && mode && !entry.modes?.some((m) => m.mode === mode))
        return fail("mode", "Choose an offered mode.");
      if (
        (sentModel || level) &&
        (!entry.capabilities.models || !found || keptLevel(found, level) !== level)
      )
        return fail("agent", "Choose an available model and thinking level.");
      if (worktree && (!bases || !base || !offered(bases, base)))
        return fail("worktree", "Choose an available worktree base.");
      target = {
        kind,
        project: raw(project),
        agent: entry.id,
        ...(!creator && mode && { mode }),
        ...(sentModel && { model: sentModel }),
        ...(level && { thinkingLevel: level }),
        ...(fast && { fast }),
        ...(start?.agent === entry.id && start.ultracode && { ultracode: true }),
        ...(worktree && base && { worktree: { base, ...(hint && { hint }) } }),
      };
    }
    const value: Definition = {
      name: name.trim() ? name : suggested || "Automation",
      enabled,
      prompt: preserve(prompt, original?.prompt),
      trigger: { kind: "time", time },
      target,
      ...(text !== undefined && { script: text }),
    };
    const issue = check(value, original, Date.now(), source.schedules?.sample);
    report(undefined);
    if (issue) fail(issue.field === "target" ? "agent" : issue.field, issue.message);
    else save(value);
  }
  const count = Array.from(prompt).length;
  return (
    <fieldset disabled={saving} className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <textarea
          aria-label="Prompt"
          placeholder="Every weekday at 8:30, tell me what changed"
          className={cx(
            fieldLook,
            "field-sizing-content max-h-80 min-h-28 w-full resize-y px-3 py-2",
          )}
          value={prompt}
          onChange={(e) => edit({ prompt: e.target.value })}
        />
        {count > promptLimit * 0.9 && (
          <p
            className={cx(
              "text-right text-small tabular-nums",
              count > promptLimit ? "text-error" : "text-muted",
            )}
          >
            {count.toLocaleString("en")} / {promptLimit.toLocaleString("en")}
          </p>
        )}
        <FieldError error={errorOf("prompt")} />
      </div>
      <Part title="When" note={readNote(read)}>
        <Timing
          time={time}
          set={setTime}
          on={enabled}
          intervalDueAt={intervalDueAt}
          error={errorOf("when")}
        />
        <Line label={enabled ? "On" : "Off"}>
          <Switch
            aria-label="Run on schedule"
            checked={enabled}
            onCheckedChange={(enabled) => edit({ enabled })}
          />
        </Line>
      </Part>
      <Part title="Where">
        {kind === "new" && (
          <Line label="Folder" error={errorOf("project")}>
            <Select
              aria-label="Folder"
              className={inLine}
              placeholder="Choose a folder"
              icon={
                chosenProject && (
                  <ProjectIcon own project={chosenProject.id} name={chosenProject.name} />
                )
              }
              items={projects.map((p) => ({
                value: p.id,
                label: p.name,
                icon: <ProjectIcon own project={p.id} name={p.name} />,
              }))}
              value={project ?? null}
              onValueChange={(project) =>
                aim({ project, worktree: undefined, base: undefined, fetch: undefined, hint: "" })
              }
            />
          </Line>
        )}
        <Line label="Runs as" error={kind === "new" ? errorOf("runs") : undefined}>
          <SegmentedControl
            aria-label="Runs as"
            options={[
              { value: "new", label: "New session" },
              { value: "self", label: "One session" },
            ]}
            value={kind}
            onValueChange={(kind) => aim({ kind })}
          />
        </Line>
        {kind === "self" ? (
          <>
            <Line label="Session" error={errorOf("runs")}>
              <Select
                aria-label="Session"
                className={inLine}
                placeholder="Choose a session"
                items={sessionItems}
                value={session ?? null}
                onValueChange={(session) => aim({ session })}
              />
            </Line>
            {deliveries && <Ways fresh={fresh} joins={joins} deaf={deaf} aim={aim} />}
          </>
        ) : (
          <>
            <Line label="Model" error={errorOf("agent")}>
              <div className="max-w-full min-w-0 rounded-full bg-control [&>button]:ml-0!">
                <ComposerPicker
                  list={list}
                  agent={entry}
                  chosen={agent ?? undefined}
                  models={models.list}
                  model={model}
                  level={level}
                  mode={null}
                  fast={fast}
                  arrow
                  disabled={false}
                  onPick={(next) => {
                    const reset = !start || next.agent !== agent;
                    aim({
                      ...(reset && {
                        agent: next.agent,
                        mode: next.agent === agent ? mode : undefined,
                      }),
                      ...((reset || next.model !== model) && { model: next.model }),
                      ...((reset || next.level !== level) && { level: next.level }),
                      ...((reset || next.fast !== fast) && { fast: next.fast }),
                    });
                  }}
                  retryAgents={reload}
                  retryModels={models.reload}
                />
              </div>
            </Line>
            {!creator && (
              <Line label="Permissions" error={errorOf("mode")}>
                <Select
                  aria-label="Permissions"
                  className={inLine}
                  value={mode ?? ""}
                  items={[{ value: "", label: "Default" }, ...modeItems(entry?.modes ?? [])]}
                  onValueChange={(v) => aim({ mode: isPermissionMode(v) ? v : undefined })}
                />
              </Line>
            )}
            <Line
              label="Run in a new worktree"
              error={errorOf("worktree")}
              below={
                !bases ? (
                  chosenProject && <BasesStatus failure={failure} reload={retry} />
                ) : needsCommit ? (
                  <span className="text-muted">{firstCommit}</span>
                ) : (
                  worktree &&
                  base && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <BasePicker
                        bases={bases}
                        value={base}
                        disabled={false}
                        onChange={(value) =>
                          aim({ base: initialBase(value ?? undefined), fetch: undefined })
                        }
                      />
                      {base.kind === "remote" && (
                        <Checkbox
                          label="Fetch first"
                          checked={base.fetch !== false}
                          onCheckedChange={(fetch) => aim({ fetch })}
                        />
                      )}
                      {hint || hinting ? (
                        <Input
                          aria-label="Branch hint"
                          placeholder="Branch hint"
                          autoFocus={hinting}
                          value={hint}
                          onChange={(e) => aim({ hint: e.target.value })}
                        />
                      ) : (
                        <Button size="small" variant="quiet" onClick={() => startHint(true)}>
                          Add a branch hint
                        </Button>
                      )}
                    </div>
                  )
                )
              }
            >
              <Switch
                aria-label="Run in a new worktree"
                checked={worktree}
                disabled={(!bases || needsCommit) && !worktree}
                onCheckedChange={(worktree) => aim({ worktree })}
              />
            </Line>
          </>
        )}
        <Line label="Name" error={errorOf("name")}>
          <Input
            aria-label="Name"
            className="w-72!"
            placeholder={suggested || "From what you write"}
            value={name}
            onChange={(e) => edit({ name: e.target.value })}
          />
        </Line>
      </Part>
      <section className="flex min-w-0 flex-col gap-2">
        <button
          type="button"
          aria-expanded={more}
          aria-controls={moreId}
          className="flex items-center gap-1.5 self-start font-semibold"
          onClick={() => showMore(!more)}
        >
          More
          <ChevronRight
            aria-hidden
            className={cx("size-4 text-muted transition-transform", more && "rotate-90")}
            strokeWidth={1.75}
          />
        </button>
        <div
          id={moreId}
          hidden={!more}
          className={more ? "flex min-w-0 flex-col gap-2" : undefined}
        >
          {time.kind === "daily" && (
            <Line label="Time zone">
              <Select
                aria-label="Time zone"
                className={inLine}
                items={[
                  ...new Set([
                    time.zone,
                    localZone(),
                    "UTC",
                    ...Intl.supportedValuesOf("timeZone"),
                  ]),
                ].map((value) => ({ value, label: value }))}
                value={time.zone}
                onValueChange={(zone) => setTime({ ...time, zone })}
              />
            </Line>
          )}
          <Line
            label="Run a script first"
            hint="It decides if there is work"
            error={errorOf("script")}
            below={
              text !== undefined && (
                <>
                  <textarea
                    aria-label="Script"
                    className={cx(fieldLook, "w-full px-3 py-2 font-code")}
                    rows={7}
                    value={script}
                    onChange={(e) => edit({ script: e.target.value })}
                  />
                  <p className="text-small text-muted">{scriptRule}</p>
                  {hidden(text) && (
                    <>
                      <p role="alert">Hidden characters are marked below.</p>
                      <ScriptText text={text} />
                    </>
                  )}
                  {original?.check?.approved === false && text === original.check.script && (
                    <TooOld className="text-small text-muted">{oldScriptAdvice}</TooOld>
                  )}
                </>
              )
            }
          >
            <Switch
              aria-label="Run a script first"
              checked={useScript}
              onCheckedChange={(useScript) => edit({ useScript })}
            />
          </Line>
          {creator && (
            <p className="text-small text-muted">
              The server limits permissions to the lower of the saved cap (
              {original?.modeCap ? modeName(original.modeCap) : "None"}) and the creator’s current
              mode ({owner?.mode ? modeName(owner.mode) : "Unknown"}).
            </p>
          )}
        </div>
      </section>
      <div className="sticky -bottom-3 -mb-3 flex justify-end gap-2 bg-float py-3">
        {cancel && <Button onClick={cancel}>Cancel</Button>}
        <Button
          variant="primary"
          disabled={disabled || (kind === "new" && !bases && !failure && !!project)}
          onClick={submit}
        >
          Save
        </Button>
      </div>
    </fieldset>
  );
}
