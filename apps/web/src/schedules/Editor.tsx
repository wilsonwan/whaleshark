import { nextTimes, scheduleSchema, weekdays, type Schedule } from "@whaleshark/protocol";
import { Toggle } from "@base-ui/react/toggle";
import { ChevronRight, Plus, X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { defaultModel, findModel, keptLevel, chosenModel } from "../agent-line/choices";
import { useOfferedAgents, useListAgentsWhenShown } from "../new-session/agents";
import { canRun, startingAgent } from "../new-session/choose";
import { ComposerPicker } from "../new-session/ComposerPicker";
import { memoryFor, newMachine, pickedIn } from "../new-session/memory";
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
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { BasePicker, BasesStatus, useBases } from "../worktrees/Bases";
import { check, localZone, preserve, type Definition, type Field, type Time } from "./form";
import { whole } from "./Links";
import { hidden, ScriptText } from "./Script";
import { dayNames, dayText } from "./timing";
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
  hint: string;
}

type Daily = Extract<Time, { kind: "daily" }>;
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

/** One line of the form: what it is on the left, its control on the right or below. */
function Line({
  label,
  hint,
  error,
  below,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | undefined;
  /** What takes the whole width under the line. */
  below?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-8.5 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <span aria-hidden className="flex flex-col">
          {label}
          {hint && <span className="text-small text-muted">{hint}</span>}
        </span>
        <div className="flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1.5">
          {children}
        </div>
      </div>
      {below}
      <FieldError error={error} />
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <h3 id={id} className="font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

function FieldError({ error }: { error?: string | undefined }) {
  return error ? (
    <p role="alert" className="text-small text-error">
      {error}
    </p>
  ) : null;
}

/** An hour after the last of `times`, or the first full hour none of them has. */
export function anotherTime(times: readonly string[]) {
  const [hour = 8, minute = 0] = (times.at(-1) ?? "").split(":").map(Number);
  const text = (hour: number, minute: number) =>
    [hour, minute].map((part) => String(part).padStart(2, "0")).join(":");
  const next = Number.isInteger(hour) && hour < 23 ? text(hour + 1, minute || 0) : undefined;
  if (next && !times.includes(next)) return next;
  return Array.from({ length: 24 }, (_, hour) => text(hour, 0)).find((t) => !times.includes(t));
}

function Days({ time, set }: { time: Daily; set: (time: Time) => void }) {
  return (
    <div role="group" aria-label="Days" className="flex gap-1">
      {weekdays.map((day) => {
        const name = dayNames[day];
        return (
          <Toggle
            key={day}
            aria-label={name}
            title={name}
            pressed={time.days.includes(day)}
            onPressedChange={(pressed) =>
              set({
                ...time,
                days: weekdays.filter((d) => (d === day ? pressed : time.days.includes(d))),
              })
            }
            className="size-7.5 rounded-full bg-control text-small font-medium text-muted transition-colors not-data-pressed:hover:bg-control-hover data-pressed:bg-accent data-pressed:text-accent-fg"
          >
            {name[0]}
          </Toggle>
        );
      })}
    </div>
  );
}

function Times({ time, set }: { time: Daily; set: (time: Time) => void }) {
  const { times } = time;
  const several = times.length > 1;
  const more = anotherTime(times);
  return (
    <div
      role="group"
      aria-label="Times"
      className="flex flex-wrap items-center justify-end gap-1.5"
    >
      {times.map((value, i) => (
        <span key={i} className="flex items-center">
          <Input
            type="time"
            aria-label={several ? `Time ${i + 1}` : "Time"}
            className="w-auto! tabular-nums [&::-webkit-calendar-picker-indicator]:hidden"
            value={value}
            onChange={(e) => {
              const { value } = e.target;
              set({ ...time, times: times.map((old, at) => (at === i ? value : old)) });
            }}
          />
          {several && (
            <IconButton
              label={`Remove ${value || `time ${i + 1}`}`}
              icon={<X />}
              onClick={() => set({ ...time, times: times.filter((_, at) => at !== i) })}
            />
          )}
        </span>
      ))}
      {more && times.length < 24 && (
        <IconButton
          label="Add a time"
          icon={<Plus />}
          onClick={() => set({ ...time, times: [...times, more] })}
        />
      )}
    </div>
  );
}

function Timing({ time, set, error }: { time: Time; set: (time: Time) => void; error?: string }) {
  const [daily, keep] = useState(time.kind === "daily" ? time : undefined);
  const zone = localZone();
  const next = nextText(time, Date.now());
  const zoneOf = (zone: string) => "Time zone: " + zone.split("/").at(-1)!.replaceAll("_", " ");
  return (
    <>
      <SegmentedControl
        aria-label="When it runs"
        className="self-start"
        options={[
          { value: "every", label: "Every…" },
          { value: "daily", label: "On days" },
          { value: "once", label: "Once" },
        ]}
        value={time.kind}
        onValueChange={(kind) => {
          if (time.kind === "daily") keep(time);
          set(
            kind === "once"
              ? { kind, at: Math.ceil(Date.now() / 60000 + 60) * 60000 }
              : kind === "every"
                ? { kind, minutes: 60 }
                : (daily ?? { kind, zone, days: [...weekdays], times: ["09:00"] }),
          );
        }}
      />
      {time.kind === "once" ? (
        <Line label="Date and time" hint={zoneOf(zone)}>
          <Input
            type="datetime-local"
            aria-label="Date and time"
            className="w-auto!"
            value={localDate(time.at)}
            onChange={(e) => set({ ...time, at: new Date(e.target.value).getTime() })}
          />
        </Line>
      ) : time.kind === "every" ? (
        <Line label="Minutes between two runs">
          <Input
            type="number"
            aria-label="Minutes"
            className="w-24!"
            min={15}
            max={10080}
            value={Number.isNaN(time.minutes) ? "" : time.minutes}
            onChange={(e) => set({ ...time, minutes: e.target.valueAsNumber })}
          />
        </Line>
      ) : (
        <>
          <Line label="Days">
            <Days time={time} set={set} />
          </Line>
          <Line label="Time" hint={zoneOf(time.zone)}>
            <Times time={time} set={set} />
          </Line>
        </>
      )}
      <FieldError error={error} />
      {next && <p className="text-small text-muted">{next}</p>}
    </>
  );
}

const scriptRule =
  "Exit 0 runs the automation with the script's output added to the prompt. Exit 1 skips this run. Anything else counts as failed.";

const inLine = "w-auto! max-w-72!";
/** What stands under More, so that a problem there opens it. */
const underMore = new Set<Place>(["script"]);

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
  const agent =
    place.agent ?? set?.agent ?? startingAgent(agents, pickedIn(memory).model?.agent ?? null);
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
    report(undefined);
    if (issue) fail(issue.field === "target" ? "agent" : issue.field, issue.message);
    else save(value);
  }
  const count = Array.from(prompt).length;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <Input
          aria-label="Name"
          placeholder="Name"
          value={name}
          onChange={(e) => edit({ name: e.target.value })}
        />
        <FieldError error={errorOf("name")} />
        <textarea
          aria-label="Prompt"
          placeholder="What should the agent do?"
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
      <Part title="When">
        <Timing time={time} set={(time) => edit({ time })} error={errorOf("when")} />
        <Line label="On">
          <Switch
            aria-label="On"
            checked={enabled}
            onCheckedChange={(enabled) => edit({ enabled })}
          />
        </Line>
      </Part>
      <Part title="Where">
        {kind === "new" && (
          <Line label="Project" error={errorOf("project")}>
            <Select
              aria-label="Project"
              className={inLine}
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
          </Line>
        )}
        <Line label="Runs as" error={kind === "new" ? errorOf("runs") : undefined}>
          <SegmentedControl
            aria-label="Runs as"
            options={[
              { value: "new", label: "New session" },
              { value: "self", label: "Continue a session" },
            ]}
            value={kind}
            onValueChange={(kind) => aim({ kind })}
          />
        </Line>
        {kind === "self" ? (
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
        ) : (
          <>
            <Line label="Model" error={errorOf("agent")}>
              <div className="max-w-full min-w-0 rounded-full bg-control [&>button]:ml-0!">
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
                  <BasesStatus failure={failure} reload={retry} />
                ) : (
                  worktree &&
                  base && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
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
                disabled={!bases && !worktree}
                onCheckedChange={(worktree) => aim({ worktree })}
              />
            </Line>
          </>
        )}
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
                onValueChange={(zone) => edit({ time: { ...time, zone } })}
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
    </div>
  );
}
