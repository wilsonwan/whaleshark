import { nextTimes, scheduleSchema, weekdays, type Schedule } from "@whaleshark/protocol";
import { useId, useState, type ReactNode } from "react";
import { defaultModel, findModel, keptLevel, chosenModel } from "../agent-line/choices";
import { useOfferedAgents, useListAgentsWhenShown } from "../new-session/agents";
import { canRun, startingAgent } from "../new-session/choose";
import { ComposerPicker } from "../new-session/ComposerPicker";
import { memoryFor, newMachine } from "../new-session/memory";
import { useModelsOf, usePreset } from "../new-session/starting";
import { offered } from "../new-session/WorktreeChoice";
import { modeItems, modeName, isPermissionMode, type PermissionMode } from "../permissions";
import { ProjectIcon } from "../projects/ProjectIcon";
import {
  useSource,
  useSourceState,
  useSessionReference,
  type Base,
  splitId,
  displayTitle,
} from "../sessions";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx, fieldLook } from "../ui/classes";
import { Input } from "../ui/Input";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { BasePicker, BasesStatus, useBases } from "../worktrees/Bases";
import { check, localZone, preserve, type Definition, type Field, type Time } from "./form";
import { whole } from "./Links";
import { hidden, ScriptText } from "./Script";
import { dayText } from "./timing";
import { oldScriptAdvice } from "./source";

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
  hint: string;
}

type Place = Field | "runs" | "project" | "agent" | "mode" | "worktree";
interface Problem {
  field: Place;
  message: string;
}

const triggerSchema = scheduleSchema.shape.trigger;
const promptLimit = 8000;

function localDate(at: number) {
  if (!Number.isFinite(at) || Number.isNaN(new Date(at).getTime())) return "";
  return new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** The next three times in words, or nothing while the time is not complete. */
export function nextText(time: Time, now: number) {
  if (!triggerSchema.safeParse({ kind: "time", time }).success) return "";
  if (time.kind === "once" && time.at <= now) return "";
  try {
    const times = nextTimes(time, now, 3);
    return times.length ? "Next: " + times.map((at) => dayText(at, now)).join(", ") : "";
  } catch {
    return "";
  }
}

function Group({
  label,
  error,
  children,
  several = false,
}: {
  label: string;
  error?: string | undefined;
  children: ReactNode;
  several?: boolean;
}) {
  const id = useId();
  return (
    <div
      {...(several && { role: "group", "aria-labelledby": id })}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <span id={id} className="text-small font-medium">
        {label}
      </span>
      {children}
      {error && (
        <p role="alert" className="text-small text-error">
          {error}
        </p>
      )}
    </div>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 text-small text-muted">
      <span aria-hidden>{label}</span>
      {children}
    </div>
  );
}

function FieldError({ error }: { error?: string | undefined }) {
  return error ? (
    <p role="alert" className="text-small text-error">
      {error}
    </p>
  ) : null;
}

const dayNames = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

const splitTimes = (text: string) => text.split(",").map((t) => t.trim());

function Timing({ time, set, error }: { time: Time; set: (time: Time) => void; error?: string }) {
  const [typed, change] = useState(time.kind === "daily" ? time.times.join(", ") : "09:00");
  const times =
    time.kind === "daily" && splitTimes(typed).join() !== time.times.join()
      ? time.times.join(", ")
      : typed;
  const zone = localZone();
  const next = nextText(time, Date.now());
  return (
    <Group label="When" error={error} several>
      <SegmentedControl
        aria-label="When it runs"
        options={[
          { value: "once", label: "Once" },
          { value: "every", label: "Every" },
          { value: "daily", label: "Daily" },
        ]}
        value={time.kind}
        onValueChange={(kind) => {
          change(times);
          set(
            kind === "once"
              ? { kind, at: Math.ceil(Date.now() / 60000 + 60) * 60000 }
              : kind === "every"
                ? { kind, minutes: 60 }
                : { kind, zone, days: [...weekdays], times: splitTimes(times) },
          );
        }}
      />
      {time.kind === "once" ? (
        <label className="flex flex-col gap-1 text-small text-muted">
          Date and time ({zone})
          <Input
            type="datetime-local"
            value={localDate(time.at)}
            onChange={(e) => set({ ...time, at: new Date(e.target.value).getTime() })}
          />
        </label>
      ) : time.kind === "every" ? (
        <label className="flex flex-col gap-1 text-small text-muted">
          Minutes
          <Input
            type="number"
            min={15}
            max={10080}
            value={Number.isNaN(time.minutes) ? "" : time.minutes}
            onChange={(e) => set({ ...time, minutes: e.target.valueAsNumber })}
          />
        </label>
      ) : (
        <>
          <label className="flex flex-col gap-1 text-small text-muted">
            Times (HH:MM, comma separated)
            <Input
              value={times}
              onChange={(e) => {
                change(e.target.value);
                set({ ...time, times: splitTimes(e.target.value) });
              }}
            />
          </label>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {weekdays.map((day) => (
              <Checkbox
                key={day}
                label={dayNames[day]}
                checked={time.days.includes(day)}
                onCheckedChange={(checked) =>
                  set({
                    ...time,
                    days: checked ? [...time.days, day] : time.days.filter((d) => d !== day),
                  })
                }
              />
            ))}
          </div>
          <Labelled label="Time zone">
            <Select
              aria-label="Time zone"
              items={[
                ...new Set([time.zone, zone, "UTC", ...Intl.supportedValuesOf("timeZone")]),
              ].map((value) => ({ value, label: value }))}
              value={time.zone}
              onValueChange={(zone) => set({ ...time, zone })}
            />
          </Labelled>
        </>
      )}
      {next && <p className="text-small text-muted">{next}</p>}
    </Group>
  );
}
const scriptRule =
  "Exit 0 runs the automation with the script's output added to the prompt. Exit 1 skips this run. Anything else counts as failed.";

/** What the person did not change shows `original`, also when that is replaced. */
export function Editor({
  original,
  draft,
  onTouch,
  save,
  cancel,
  disabled,
}: {
  original?: Schedule;
  draft?: Draft;
  onTouch?: () => void;
  save: (value: Definition) => void;
  cancel?: () => void;
  disabled: boolean;
}) {
  const source = useSource();
  const state = useSourceState();
  const creator =
    original?.createdBy.kind === "agent" ? whole(source, original.createdBy.session) : undefined;
  useSessionReference(creator);
  const owner = state?.sessions.find((s) => s.id === creator);
  const here = (row: { machine: string }) => !source.forMachine || row.machine === source.machineId;
  const projects =
    state?.projects.filter((p) => here(p) && (!creator || p.id === owner?.project)) ?? [];
  const sessions =
    state?.sessions.filter(
      (s) => here(s) && !s.parent && s.archivedAt === null && (!creator || s.id === creator),
    ) ?? [];
  function raw(key: string) {
    if (!source.forMachine) return key;
    const target = splitId(key);
    return target && target.machine === source.machineId ? target.id : "";
  }
  const memory = memoryFor(source.machineId ?? newMachine());
  const initial = original?.target ?? draft?.from;
  const start = initial?.kind === "new" ? initial : undefined;
  const [own, change] = useState<{
    name?: string;
    enabled?: boolean;
    prompt?: string;
    time?: Time;
    target?: Target;
    script?: string;
    useScript?: boolean;
  }>({});
  function edit(values: typeof own) {
    onTouch?.();
    change((before) => ({ ...before, ...values }));
  }
  const name = own.name ?? original?.name ?? draft?.name ?? "";
  const enabled = own.enabled ?? original?.enabled ?? false;
  const prompt = own.prompt ?? original?.prompt ?? draft?.prompt ?? "";
  const time: Time = own.time ??
    original?.trigger.time ??
    draft?.time ?? { kind: "every", minutes: 60 };
  const saved = initial?.kind === "self" ? whole(source, initial.session) : undefined;
  const place: Target = own.target ?? {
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
  };
  const aim = (values: Partial<Target>) => edit({ target: { ...place, ...values } });
  const { kind, mode, hint } = place;
  const lastProject = projects.find((p) => p.id === memory.project)?.id;
  const project = place.project ?? lastProject ?? projects[0]?.id;
  const chosenProject = projects.find((p) => p.id === project);
  useSessionReference(saved === creator ? undefined : saved);
  const archived = state?.sessions.find(
    (s) => s.id === saved && place.session === saved && here(s) && s.archivedAt !== null,
  );
  const sessionItems = sessions.map((s) => ({
    value: s.id,
    label: displayTitle(s.title),
    disabled: false,
  }));
  if (archived)
    sessionItems.push({
      value: archived.id,
      label: displayTitle(archived.title) + " (archived)",
      disabled: true,
    });
  const session = place.session ?? sessions[0]?.id;
  const { list, reload } = useOfferedAgents(source, start?.agent);
  useListAgentsWhenShown(source, "schedules");
  const agents = list.status === "listed" ? list.agents : [];
  const preset = usePreset(source, list.status === "listed" ? list.agents : null);
  const set = !place.agent && !preset.problem && preset.agent ? preset.choice : null;
  const agent = place.agent ?? set?.agent ?? startingAgent(agents, memory.agent);
  const entry = agents.find((a) => a.id === agent);
  const models = useModelsOf(source, entry, preset, kind === "new");
  const model = set ? set.model : place.model;
  const found = model === null ? defaultModel(models.list) : findModel(models.list, model);
  const level = set ? keptLevel(found, set.level) : place.level;
  const fast = !!found?.fast && (set ? set.fast : place.fast);
  const sentModel = model ?? (level === null && !fast ? null : (found?.id ?? null));
  const {
    bases,
    failure,
    reload: retry,
  } = useBases(
    kind === "new" && projects.some((p) => p.id === project) ? (project ?? null) : null,
    "new-session",
  );
  const worktree = place.worktree ?? bases?.defaults.worktreeByDefault ?? false;
  const base = place.base ?? bases?.default;
  const script = own.script ?? original?.check?.script ?? draft?.script ?? "";
  const useScript = own.useScript ?? (!!original?.check || !!draft?.script);
  const text = useScript ? preserve(script, original?.check?.script) : undefined;
  const [hinting, startHint] = useState(false);
  const [problem, report] = useState<Problem>();
  const errorOf = (field: Place) => (problem?.field === field ? problem.message : undefined);
  function fail(field: Place, message: string) {
    report({ field, message });
  }
  function submit() {
    let target: Schedule["target"];
    if (initial && !own.target) target = initial;
    else if (kind === "self") {
      if (!session || !sessions.some((s) => s.id === session))
        return fail("runs", "Choose an available session.");
      target = { kind, session: raw(session) };
    } else {
      if (!project || !projects.some((p) => p.id === project))
        return fail("project", "Choose an available project.");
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
      const selectedBase =
        base?.kind === "remote" && !place.base ? { ...base, fetch: base.fetch !== false } : base;
      target = {
        kind,
        project: raw(project),
        agent: entry.id,
        ...(!creator && mode && { mode }),
        ...(sentModel && { model: sentModel }),
        ...(level && { thinkingLevel: level }),
        ...(fast && { fast }),
        ...(worktree &&
          selectedBase && { worktree: { base: selectedBase, ...(hint && { hint }) } }),
      };
    }
    const value: Definition = {
      name,
      enabled,
      prompt: preserve(prompt, original?.prompt),
      trigger: { kind: "time", time },
      target,
      ...(text !== undefined && { script: text }),
    };
    const issue = check(value, original, Date.now(), source.schedules?.sample);
    report(
      issue && { field: issue.field === "target" ? "agent" : issue.field, message: issue.message },
    );
    if (!issue) save(value);
  }
  const count = Array.from(prompt).length;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-x-6 gap-y-4 min-[900px]:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="flex flex-col gap-1.5 text-small font-medium">
              Name
              <Input value={name} onChange={(e) => edit({ name: e.target.value })} />
            </label>
            <FieldError error={errorOf("name")} />
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-1.5">
            <label className="flex min-h-0 flex-1 flex-col gap-1.5 text-small font-medium">
              <span className="flex items-baseline justify-between gap-2">
                Prompt
                <span
                  className={cx(
                    "font-normal tabular-nums",
                    count > promptLimit ? "text-error" : "text-muted",
                  )}
                >
                  {count.toLocaleString("en")} / {promptLimit.toLocaleString("en")}
                </span>
              </span>
              <textarea
                className={cx(fieldLook, "min-h-48 w-full flex-1 resize-y px-3 py-2 font-normal")}
                rows={12}
                value={prompt}
                onChange={(e) => edit({ prompt: e.target.value })}
              />
            </label>
            <FieldError error={errorOf("prompt")} />
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Timing time={time} set={(time) => edit({ time })} error={errorOf("when")} />
          <Group label="Runs as" error={errorOf("runs")}>
            <SegmentedControl
              aria-label="Runs as"
              options={[
                { value: "new", label: "New session" },
                { value: "self", label: "Continue a session" },
              ]}
              value={kind}
              onValueChange={(kind) => aim({ kind })}
            />
            {kind === "self" && (
              <Select
                aria-label="Session"
                placeholder="Choose a session"
                items={sessionItems}
                value={session ?? null}
                onValueChange={(session) => aim({ session })}
              />
            )}
            {creator && (
              <p className="text-small text-muted">
                The server limits permissions to the lower of the saved cap (
                {original?.modeCap ? modeName(original.modeCap) : "None"}) and the creator’s current
                mode ({owner?.mode ? modeName(owner.mode) : "Unknown"}).
              </p>
            )}
          </Group>
          {kind === "new" && (
            <>
              <Group label="Project" error={errorOf("project")}>
                <Select
                  aria-label="Project"
                  placeholder="Choose a project"
                  icon={
                    chosenProject && (
                      <ProjectIcon project={chosenProject.id} name={chosenProject.name} />
                    )
                  }
                  items={projects.map((p) => ({
                    value: p.id,
                    label: p.name,
                    icon: <ProjectIcon project={p.id} name={p.name} />,
                  }))}
                  value={project ?? null}
                  onValueChange={(project) =>
                    aim({ project, worktree: undefined, base: undefined, hint: "" })
                  }
                />
              </Group>
              <Group label="Agent and model" error={errorOf("agent")}>
                <div className="min-w-0 rounded-row bg-fill [&>button]:ml-0! [&>button]:w-full">
                  <ComposerPicker
                    list={list}
                    agent={entry}
                    models={models.list}
                    model={model}
                    level={level}
                    mode={null}
                    fast={fast}
                    arrow
                    disabled={false}
                    onPick={(next) =>
                      aim({
                        agent: next.agent,
                        model: next.model,
                        level: next.level,
                        fast: next.fast,
                        mode: next.agent === agent ? mode : undefined,
                      })
                    }
                    retryAgents={reload}
                    retryModels={models.reload}
                  />
                </div>
              </Group>
              {!creator && (
                <Group label="Permission mode" error={errorOf("mode")}>
                  <Select
                    aria-label="Permission mode"
                    value={mode ?? ""}
                    items={[{ value: "", label: "Default" }, ...modeItems(entry?.modes ?? [])]}
                    onValueChange={(v) => aim({ mode: isPermissionMode(v) ? v : undefined })}
                  />
                </Group>
              )}
              <div role="group" aria-label="Worktree" className="flex min-w-0 flex-col gap-1.5">
                <Switch
                  label="Run in a new worktree"
                  checked={worktree}
                  disabled={!bases && !worktree}
                  onCheckedChange={(worktree) => aim({ worktree })}
                />
                {!bases ? (
                  <BasesStatus failure={failure} reload={retry} />
                ) : (
                  worktree &&
                  base && (
                    <>
                      <BasePicker
                        bases={bases}
                        value={base}
                        disabled={false}
                        onChange={(value) => aim({ base: value ?? undefined })}
                      />
                      {base.kind === "remote" && (
                        <Checkbox
                          label="Fetch first"
                          checked={base.fetch !== false}
                          onCheckedChange={(fetch) => aim({ base: { ...base, fetch } })}
                        />
                      )}
                      {hint || hinting ? (
                        <label className="flex flex-col gap-1 text-small text-muted">
                          Branch hint
                          <Input
                            autoFocus={hinting}
                            value={hint}
                            onChange={(e) => aim({ hint: e.target.value })}
                          />
                        </label>
                      ) : (
                        <Button
                          size="small"
                          variant="quiet"
                          className="-ml-3 self-start"
                          onClick={() => startHint(true)}
                        >
                          Add a branch hint
                        </Button>
                      )}
                    </>
                  )
                )}
                <FieldError error={errorOf("worktree")} />
              </div>
            </>
          )}
          <div role="group" aria-label="Check script" className="flex min-w-0 flex-col gap-1.5">
            <Switch
              label="Run a script first"
              checked={useScript}
              onCheckedChange={(useScript) => edit({ useScript })}
            />
            {text !== undefined && (
              <>
                <p className="text-small text-muted">{scriptRule}</p>
                <textarea
                  aria-label="Script"
                  className={cx(fieldLook, "w-full px-3 py-2 font-code")}
                  rows={7}
                  value={script}
                  onChange={(e) => edit({ script: e.target.value })}
                />
                {hidden(text) && (
                  <>
                    <p role="alert">Hidden characters are marked below.</p>
                    <ScriptText text={text} />
                  </>
                )}
                {original?.check?.approved === false && text === original.check.script && (
                  <p className="text-small text-muted">{oldScriptAdvice}</p>
                )}
              </>
            )}
            <FieldError error={errorOf("script")} />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Switch label="On" checked={enabled} onCheckedChange={(enabled) => edit({ enabled })} />
        <span className="ml-auto" />
        {cancel && <Button onClick={cancel}>Cancel</Button>}
        <Button
          variant="primary"
          disabled={disabled || (kind === "new" && !bases && !failure && !!project)}
          onClick={submit}
        >
          Save
        </Button>
      </div>
    </div>
  );
}
