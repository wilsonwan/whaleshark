import { nextTimes, scheduleSchema, weekdays, type Schedule } from "@whaleshark/protocol";
import { useId, useState, type ReactNode } from "react";
import { defaultModel, findModel, keptLevel, chosenModel } from "../agent-line/choices";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import { canRun, startingAgent } from "../new-session/choose";
import { ComposerPicker } from "../new-session/ComposerPicker";
import { memoryFor, newMachine } from "../new-session/memory";
import { useModelsOf, usePreset } from "../new-session/starting";
import { offered } from "../new-session/WorktreeChoice";
import { modeItems } from "../permissions/ModePicker";
import { isPermissionMode } from "../permissions/modes";
import { ProjectIcon } from "../projects/ProjectIcon";
import { useSource, useSourceState, useSessionReference, type Base } from "../sessions/data";
import { splitId } from "../sessions/whole-id";
import { displayTitle } from "../sessions/title";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";
import { hiddenRanges, Revealed } from "../ui/Revealed";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { BasePicker, BasesStatus, useBases } from "../worktrees/Bases";
import { check, localZone, preserve, type Definition, type Field, type Time } from "./form";
import { whole } from "./Links";
import { dayText } from "./timing";

/** What a new automation starts with, from a template or a copy. */
export interface Draft {
  name: string;
  prompt: string;
  time: Time;
  target: "new" | "self";
  worktree: boolean;
  script?: string;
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

function Timing({ time, set, error }: { time: Time; set: (time: Time) => void; error?: string }) {
  const [times, change] = useState(time.kind === "daily" ? time.times.join(", ") : "09:00");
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
        onValueChange={(kind) =>
          set(
            kind === "once"
              ? { kind, at: Math.ceil(Date.now() / 60000 + 60) * 60000 }
              : kind === "every"
                ? { kind, minutes: 60 }
                : { kind, zone, days: [...weekdays], times: times.split(",").map((t) => t.trim()) },
          )
        }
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
                set({ ...time, times: e.target.value.split(",").map((t) => t.trim()) });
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
          <Select
            aria-label="Time zone"
            items={[
              ...new Set([time.zone, zone, "UTC", ...Intl.supportedValuesOf("timeZone")]),
            ].map((value) => ({ value, label: value }))}
            value={time.zone}
            onValueChange={(zone) => set({ ...time, zone })}
          />
        </>
      )}
      {next && <p className="text-small text-muted">{next}</p>}
    </Group>
  );
}
export function hidden(text: string) {
  return Array.from(text).some((c) => {
    const n = c.charCodeAt(0);
    return (
      (n !== 10 && (n < 32 || (n >= 127 && n <= 159))) ||
      hiddenRanges.some(([a, b]) => a <= n && n <= b)
    );
  });
}
export function ScriptText({ text }: { text: string }) {
  return (
    <pre className="font-code whitespace-pre-wrap wrap-anywhere">
      <Revealed text={text} controls />
    </pre>
  );
}
export const scriptRule =
  "Exit 0 runs the automation with the script's output added to the prompt. Exit 1 skips this run. Anything else counts as failed.";

export function Editor({
  original,
  draft,
  save,
  cancel,
  disabled,
}: {
  original?: Schedule;
  draft?: Draft;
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
  const initial = original?.target;
  const start = initial?.kind === "new" ? initial : undefined;
  const [name, setName] = useState(original?.name ?? draft?.name ?? "");
  const [enabled, setEnabled] = useState(original?.enabled ?? false);
  const [prompt, setPrompt] = useState(original?.prompt ?? draft?.prompt ?? "");
  const [time, setTime] = useState<Time>(
    original?.trigger.time ?? draft?.time ?? { kind: "every", minutes: 60 },
  );
  const [changedTarget, markTarget] = useState(false);
  const [kind, setKind] = useState<"new" | "self">(initial?.kind ?? draft?.target ?? "new");
  const [selected, select] = useState(start ? whole(source, start.project) : undefined);
  const lastProject = projects.find((p) => p.id === memory.project)?.id;
  const project = selected ?? lastProject ?? projects[0]?.id;
  const chosenProject = projects.find((p) => p.id === project);
  const saved = initial?.kind === "self" ? whole(source, initial.session) : undefined;
  useSessionReference(saved === creator ? undefined : saved);
  const [chosen, choose] = useState(saved);
  const archived = state?.sessions.find(
    (s) => s.id === saved && chosen === saved && here(s) && s.archivedAt !== null,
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
  const session = chosen ?? sessions[0]?.id;
  const { list, reload } = useAgentList(source);
  useListAgentsWhenShown(source, "schedules");
  const agents = list.status === "listed" ? list.agents : [];
  const [picked, pick] = useState(start?.agent);
  const preset = usePreset(source, list.status === "listed" ? list.agents : null);
  const set = !picked && !preset.problem && preset.agent ? preset.choice : null;
  const agent = picked ?? set?.agent ?? startingAgent(agents, memory.agent);
  const entry = agents.find((a) => a.id === agent);
  const [mode, setMode] = useState(start?.mode);
  const [ownModel, setModel] = useState<string | null>(
    start?.model ? chosenModel(start.agent, start.model) : null,
  );
  const [ownLevel, setLevel] = useState<string | null>(start?.thinkingLevel ?? null);
  const [ownFast, setFast] = useState(!!start?.fast);
  const models = useModelsOf(source, entry, preset, kind === "new");
  const model = set ? set.model : ownModel;
  const found = model === null ? defaultModel(models.list) : findModel(models.list, model);
  const level = set ? keptLevel(found, set.level) : ownLevel;
  const fast = !!found?.fast && (set ? set.fast : ownFast);
  const sentModel = model ?? (level === null && !fast ? null : (found?.id ?? null));
  const {
    bases,
    failure,
    reload: retry,
  } = useBases(
    kind === "new" && projects.some((p) => p.id === project) ? (project ?? null) : null,
    "new-session",
  );
  const [checked, toggleWorktree] = useState(start ? !!start.worktree : draft?.worktree);
  const worktree = checked ?? bases?.defaults.worktreeByDefault ?? false;
  const [choice, setBase] = useState<Base | undefined>(start?.worktree?.base);
  const base = choice ?? bases?.default;
  const [hint, setHint] = useState(start?.worktree?.hint ?? "");
  const [script, setScript] = useState(original?.check?.script ?? draft?.script ?? "");
  const [useScript, toggle] = useState(!!original?.check || !!draft?.script);
  const text = useScript ? preserve(script, original?.check?.script) : undefined;
  const [problem, report] = useState<Problem>();
  const errorOf = (field: Place) => (problem?.field === field ? problem.message : undefined);
  function fail(field: Place, message: string) {
    report({ field, message });
  }
  function submit() {
    let target: Schedule["target"];
    if (initial && !changedTarget) target = initial;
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
        base?.kind === "remote" && !choice ? { ...base, fetch: base.fetch !== false } : base;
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
              <Input value={name} onChange={(e) => setName(e.target.value)} />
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
                className="min-h-48 w-full flex-1 resize-y rounded-lg border border-line bg-surface p-2 font-normal focus:outline-line-strong"
                rows={12}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
            <FieldError error={errorOf("prompt")} />
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Timing time={time} set={setTime} error={errorOf("when")} />
          <Group label="Runs as" error={errorOf("runs")}>
            <SegmentedControl
              aria-label="Runs as"
              options={[
                { value: "new", label: "New session" },
                { value: "self", label: "Continue a session" },
              ]}
              value={kind}
              onValueChange={(v) => {
                markTarget(true);
                setKind(v);
              }}
            />
            {kind === "self" && (
              <Select
                aria-label="Session"
                placeholder="Choose a session"
                items={sessionItems}
                value={session ?? null}
                onValueChange={(v) => {
                  markTarget(true);
                  choose(v);
                }}
              />
            )}
            {creator && (
              <p className="text-small text-muted">
                The server limits permissions to the lower of the saved cap ({original?.modeCap})
                and the creator’s current mode ({owner?.mode ?? "unknown"}).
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
                  onValueChange={(value) => {
                    markTarget(true);
                    select(value);
                    toggleWorktree(undefined);
                    setBase(undefined);
                    setHint("");
                  }}
                />
              </Group>
              <Group label="Agent and model" error={errorOf("agent")}>
                <div className="min-w-0 rounded-lg border border-line [&>button]:ml-0! [&>button]:h-8! [&>button]:w-full">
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
                    onPick={(next) => {
                      markTarget(true);
                      if (next.agent !== agent) setMode(undefined);
                      pick(next.agent);
                      setModel(next.model);
                      setLevel(next.level);
                      setFast(next.fast);
                    }}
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
                    onValueChange={(v) => {
                      markTarget(true);
                      setMode(isPermissionMode(v) ? v : undefined);
                    }}
                  />
                </Group>
              )}
              <Group label="Worktree" error={errorOf("worktree")} several>
                <Switch
                  label="Run in a new worktree"
                  checked={worktree}
                  disabled={!bases && !worktree}
                  onCheckedChange={(v) => {
                    markTarget(true);
                    toggleWorktree(v);
                  }}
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
                        onChange={(value) => {
                          markTarget(true);
                          setBase(value ?? undefined);
                        }}
                      />
                      {base.kind === "remote" && (
                        <Checkbox
                          label="Fetch first"
                          checked={base.fetch !== false}
                          onCheckedChange={(fetch) => {
                            markTarget(true);
                            setBase({ ...base, fetch });
                          }}
                        />
                      )}
                      <label className="flex flex-col gap-1 text-small text-muted">
                        Branch hint
                        <Input
                          value={hint}
                          onChange={(e) => {
                            markTarget(true);
                            setHint(e.target.value);
                          }}
                        />
                      </label>
                    </>
                  )
                )}
              </Group>
            </>
          )}
          <Group label="Check script" error={errorOf("script")} several>
            <Switch label="Run a script first" checked={useScript} onCheckedChange={toggle} />
            {text !== undefined && (
              <>
                <p className="text-small text-muted">{scriptRule}</p>
                <textarea
                  aria-label="Script"
                  className="w-full rounded-lg border border-line bg-surface p-2 font-code focus:outline-line-strong"
                  rows={5}
                  value={script}
                  onChange={(e) => setScript(e.target.value)}
                />
                {hidden(text) && (
                  <>
                    <p role="alert">Hidden characters are marked below.</p>
                    <ScriptText text={text} />
                  </>
                )}
                {text !== original?.check?.script ? (
                  <p className="text-small text-muted">
                    {draft?.script && text === draft.script
                      ? "The script must be approved before it runs. Saving approves it, so read it first."
                      : "Saving approves this script."}
                  </p>
                ) : (
                  !original.check.approved && (
                    <p className="text-small text-muted">
                      This script still needs a review. Saving will not approve it.
                    </p>
                  )
                )}
              </>
            )}
          </Group>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Switch label="On" checked={enabled} onCheckedChange={setEnabled} />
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
