import { weekdays, type Schedule } from "@whaleshark/protocol";
import { useState } from "react";
import { chosenModel, defaultModel, findModel, keptLevel } from "../agent-line/choices";
import { ModelPicker, ThinkingPicker } from "../agent-line/ModelPickers";
import { useOfferedAgents, useListAgentsWhenShown } from "../new-session/agents";
import { canRun, startingAgent } from "../new-session/choose";
import { useModelsOf, usePreset } from "../new-session/starting";
import { AgentPicker } from "../new-session/NewSessionView";
import { offered } from "../new-session/WorktreeChoice";
import { modeItems } from "../permissions/ModePicker";
import { isPermissionMode } from "../permissions/modes";
import { useSource, useSourceState, useSessionReference, type Base } from "../sessions/data";
import { splitId } from "../sessions/whole-id";
import { displayTitle } from "../sessions/title";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Input } from "../ui/Input";
import { hiddenRanges, Revealed } from "../ui/Revealed";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { BasePicker, BasesStatus, useBases } from "../worktrees/Bases";
import { localZone, preserve, validate, type Definition, type Time } from "./form";
import { whole } from "./Links";

function localDate(at: number) {
  if (!Number.isFinite(at) || Number.isNaN(new Date(at).getTime())) return "";
  return new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function Timing({ time, set }: { time: Time; set: (time: Time) => void }) {
  const [times, change] = useState(time.kind === "daily" ? time.times.join(", ") : "07:00");
  const zone = localZone();
  return (
    <>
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
                ? { kind, minutes: 30 }
                : { kind, zone, days: [...weekdays], times: times.split(",").map((t) => t.trim()) },
          )
        }
      />
      {time.kind === "once" ? (
        <label>
          Once ({zone})
          <Input
            type="datetime-local"
            value={localDate(time.at)}
            onChange={(e) => set({ ...time, at: new Date(e.target.value).getTime() })}
          />
        </label>
      ) : time.kind === "every" ? (
        <label>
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
          <label>
            Times (HH:MM, comma separated)
            <Input
              value={times}
              onChange={(e) => {
                change(e.target.value);
                set({ ...time, times: e.target.value.split(",").map((t) => t.trim()) });
              }}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {weekdays.map((day) => (
              <Checkbox
                key={day}
                label={day}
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
    </>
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
export function Editor({
  original,
  save,
  disabled,
}: {
  original?: Schedule;
  save: (value: Definition) => void;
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
  const initial = original?.target;
  const start = initial?.kind === "new" ? initial : undefined;
  const [name, setName] = useState(original?.name ?? "");
  const [enabled, setEnabled] = useState(original?.enabled ?? true);
  const [prompt, setPrompt] = useState(original?.prompt ?? "");
  const [time, setTime] = useState<Time>(original?.trigger.time ?? { kind: "every", minutes: 30 });
  const [changedTarget, markTarget] = useState(false);
  const [kind, setKind] = useState<"new" | "self">(initial?.kind ?? "new");
  const [selected, select] = useState(start ? whole(source, start.project) : undefined);
  const project = selected ?? projects[0]?.id;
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
  const { list, reload } = useOfferedAgents(source, start?.agent);
  useListAgentsWhenShown(source, "schedules");
  const agents = list.status === "listed" ? list.agents : [];
  const [picked, pick] = useState(start?.agent);
  const preset = usePreset(source, list.status === "listed" ? list.agents : null);
  const set = !picked && !preset.problem && preset.agent ? preset.choice : null;
  const agent = picked ?? set?.agent ?? startingAgent(agents, null);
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
  function chooseModel(next: { model: string | null; level: string | null; fast: boolean }) {
    markTarget(true);
    pick(agent ?? undefined);
    setModel(next.model);
    setLevel(next.level);
    setFast(next.fast);
  }
  const sentModel = model ?? (level === null && !fast ? null : (found?.id ?? null));
  const {
    bases,
    failure,
    reload: retry,
  } = useBases(
    kind === "new" && projects.some((p) => p.id === project) ? (project ?? null) : null,
    "new-session",
  );
  const [checked, check] = useState(start ? !!start.worktree : undefined);
  const worktree = checked ?? bases?.defaults.worktreeByDefault ?? false;
  const [choice, setBase] = useState<Base | undefined>(start?.worktree?.base);
  const base = choice ?? bases?.default;
  const [hint, setHint] = useState(start?.worktree?.hint ?? "");
  const [script, setScript] = useState(original?.check?.script ?? "");
  const [useScript, toggle] = useState(!!original?.check);
  const text = useScript ? preserve(script, original?.check?.script) : undefined;
  const [error, report] = useState("");
  function submit() {
    let target: Schedule["target"];
    if (initial && !changedTarget) target = initial;
    else if (kind === "self") {
      if (!session || !sessions.some((s) => s.id === session))
        return report("Choose an available session.");
      target = { kind, session: raw(session) };
    } else {
      if (!project || !projects.some((p) => p.id === project))
        return report("Choose an available project.");
      if (!entry || !canRun(entry)) return report("Choose an available agent.");
      if (!creator && mode && !entry.modes?.some((m) => m.mode === mode))
        return report("Choose an offered mode.");
      if (
        (sentModel || level) &&
        (!entry.capabilities.models || !found || keptLevel(found, level) !== level)
      )
        return report("Choose an available model and thinking level.");
      if (worktree && (!bases || !base || !offered(bases, base)))
        return report("Choose an available worktree base.");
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
    const problem = validate(value, original, Date.now(), source.schedules?.sample);
    report(problem ?? "");
    if (!problem) save(value);
  }
  return (
    <>
      <label>
        Name
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <Switch label="Enabled" checked={enabled} onCheckedChange={setEnabled} />
      <label>
        Prompt ({Array.from(prompt).length}/8000)
        <textarea
          className="w-full rounded-lg bg-surface p-2 focus:outline-line-strong"
          rows={4}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      <Timing time={time} set={setTime} />
      <SegmentedControl
        aria-label="Target"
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
      {creator && (
        <p>
          The server limits permissions to the lower of the saved cap ({original?.modeCap}) and the
          creator’s current mode ({owner?.mode ?? "unknown"}).
        </p>
      )}
      {kind === "self" ? (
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
      ) : (
        <>
          <Select
            aria-label="Project"
            placeholder="Choose a project"
            items={projects.map((p) => ({ value: p.id, label: p.name }))}
            value={project ?? null}
            onValueChange={(value) => {
              markTarget(true);
              select(value);
              check(undefined);
              setBase(undefined);
              setHint("");
            }}
          />
          <AgentPicker
            list={list}
            chosen={agent}
            onChoose={(id) => {
              markTarget(true);
              pick(id);
              setMode(undefined);
              setModel(null);
              setLevel(null);
              setFast(false);
            }}
            onRetry={reload}
          />
          {!creator && (
            <Select
              aria-label="Permission mode"
              value={mode ?? ""}
              items={[{ value: "", label: "Default" }, ...modeItems(entry?.modes ?? [])]}
              onValueChange={(v) => {
                markTarget(true);
                setMode(isPermissionMode(v) ? v : undefined);
              }}
            />
          )}
          {entry?.capabilities.models && (
            <ModelPicker
              list={models.list}
              value={model}
              busy={false}
              disabled={false}
              onChoose={(next) => chooseModel({ model: next, level: null, fast: false })}
              onRetry={models.reload}
            />
          )}
          {found && found.levels.length > 0 && (
            <ThinkingPicker
              model={found}
              value={level}
              busy={false}
              disabled={false}
              onChoose={(next) => chooseModel({ model, level: next, fast })}
            />
          )}
          {found?.fast && (
            <Checkbox
              label="Fast mode"
              checked={fast}
              onCheckedChange={(next) => chooseModel({ model, level, fast: next })}
            />
          )}
          <Checkbox
            label="Worktree"
            checked={worktree}
            disabled={!bases && !worktree}
            onCheckedChange={(v) => {
              markTarget(true);
              check(v);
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
                <label>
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
        </>
      )}
      <Checkbox label="Check script" checked={useScript} onCheckedChange={toggle} />
      {text !== undefined && (
        <>
          <p>
            Runs as you in the target folder (the project before a new worktree). Exit 0 means work
            even with empty output, 1 means no work and other exits fail.
          </p>
          <textarea
            aria-label="Script"
            className="w-full rounded-lg bg-surface p-2 focus:outline-line-strong font-code"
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
            <p>Saving approves this script.</p>
          ) : (
            !original.check.approved && (
              <p>This script still needs a review. Saving will not approve it.</p>
            )
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <Button
        variant="primary"
        disabled={disabled || (kind === "new" && !bases && !failure && !!project)}
        onClick={submit}
      >
        Save
      </Button>
    </>
  );
}
