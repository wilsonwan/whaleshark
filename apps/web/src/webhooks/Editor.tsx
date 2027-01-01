import {
  defaultWebhookRuns,
  maxWebhookRuns,
  maxWebhookConditions,
  maxWebhookName,
  maxWebhookPrompt,
  maxWebhookEvents,
  validWebhookPath,
  type Webhook,
  type WebhookFilter,
  type MissionAgent,
} from "@whaleshark/protocol";
import { useState } from "react";
import { useOrderedFolders } from "../folder-pins";
import { useStartingAgent, AgentLine, agentIn, unable } from "../missions";
import { modeItems, type PermissionMode } from "../permissions";
import { Part, Line, FieldError, whole } from "../schedules";
import { splitId, useSource } from "../sessions";
import { useBases, needsFirstCommit } from "../worktrees";
import { Button } from "../ui/Button";
import { fieldLook } from "../ui/classes";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import type { Definition } from "./source";

type Condition = WebhookFilter["conditions"][number];
const operators: Condition["op"][] = ["is", "is-not", "contains", "exists"];
const safe = (mode: PermissionMode): mode is Webhook["mode"] =>
  mode === "ask" || mode === "accept-edits" || mode === "auto";

export function Editor({
  original,
  extended,
  save,
  busy,
}: {
  original: Webhook | undefined;
  extended: boolean;
  save: (value: Definition) => void;
  busy: boolean;
}) {
  const source = useSource();
  const projects =
    useOrderedFolders()?.projects.filter(
      (p) => !p.withoutFolder && (!source.forMachine || p.machine === source.machineId),
    ) ?? [];
  const [name, setName] = useState(original?.name ?? "");
  const [enabled, enable] = useState(original?.enabled ?? false);
  const [sender, send] = useState<Webhook["sender"]>(original?.sender ?? "github");
  const [prompt, write] = useState(original?.prompt ?? "");
  const [folder, choose] = useState(original ? whole(source, original.project) : projects[0]?.id);
  const { bases, failure, reload } = useBases(folder ?? null, "new-session");
  const [path, group] = useState(original?.coalesce?.path ?? "");
  const [seconds, wait] = useState(String(original?.coalesce?.seconds ?? 120));
  const [limit, setLimit] = useState(String(original?.perHour ?? defaultWebhookRuns));
  const [eventNames, setEventNames] = useState(original?.filter?.events ?? []);
  const [eventText, setEventText] = useState<string>();
  const separateLines = sender === "other" || eventNames.some((name) => name.includes(","));
  const [conditions, change] = useState(original?.filter?.conditions ?? []);
  const from = useStartingAgent("webhooks", folder);
  const [selected, select] = useState<MissionAgent | undefined>(original);
  const value = selected ?? from.starting;
  const agent = agentIn(from, value);
  const modes = modeItems(agent?.modes ?? []).filter((item) => safe(item.value));
  const [mode, permit] = useState<PermissionMode | undefined>(original?.mode);
  const permission = mode ?? modes[0]?.value;
  const [error, report] = useState<string>();
  function currentEvents() {
    if (eventText === undefined) return eventNames;
    return eventText
      .split(separateLines ? /\r?\n/ : ",")
      .map((e) => e.trim())
      .filter(Boolean);
  }
  function submit() {
    const project = folder && source.forMachine ? splitId(folder)?.id : folder;
    if (!name.trim() || Array.from(name).length > maxWebhookName)
      return report("Give the webhook a name of up to 60 characters.");
    if (!prompt.trim() || Array.from(prompt).length > maxWebhookPrompt)
      return report("Write a prompt of up to 8,000 characters.");
    if (!project || !projects.some((p) => p.id === folder) || !bases || needsFirstCommit(bases))
      return report("Choose a Git folder with a commit.");
    const problem = unable(agent, false);
    if (!value || problem) return report(problem ?? "Choose an agent.");
    if (!permission || !safe(permission) || !modes.some((m) => m.value === permission))
      return report("Choose an available permission mode.");
    const perHour = Number(limit);
    if (!Number.isInteger(perHour) || perHour < 1 || perHour > maxWebhookRuns)
      return report("Choose 1 to 60 runs an hour.");
    const list = currentEvents();
    if (list.length > maxWebhookEvents || list.some((e) => Array.from(e).length > 256))
      return report("Use up to 10 event names of up to 256 characters each.");
    if (conditions.some((c) => !validWebhookPath(c.path)))
      return report("Use a path like issue.labels.0.name for each condition.");
    const grouping = extended && path.trim() !== "";
    if (grouping && !validWebhookPath(path))
      return report("Use a path like issue.id to group deliveries.");
    if (grouping && (!/^\d+$/.test(seconds) || Number(seconds) < 10 || Number(seconds) > 3600))
      return report("Wait must be 10 to 3,600 whole seconds.");
    const parsed = source.webhooks!.parse({
      name: name.trim(),
      enabled,
      project,
      prompt,
      agent: value.agent,
      model: value.model,
      thinkingLevel: value.thinkingLevel,
      mode: permission,
      sender,
      perHour,
      ...(extended && { coalesce: grouping ? { path, seconds: Number(seconds) } : null }),
      filter: list.length || conditions.length ? { events: list, conditions } : null,
    });
    if (!parsed.success)
      return report(
        "Check the " + String(parsed.error.issues[0]?.path[0] ?? "fields") + " and try again.",
      );
    report(undefined);
    save(parsed.data);
  }
  return (
    <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
      {!original && (
        <p className="text-muted">
          Anyone who knows the secret can start work on this computer, and text from outside can try
          to mislead the agent.
        </p>
      )}
      <Line label="Name">
        <Input
          aria-label="Name"
          value={name}
          className="w-72!"
          placeholder="Review new issues"
          onChange={(e) => setName(e.target.value)}
        />
      </Line>
      <textarea
        aria-label="Prompt"
        className={fieldLook + " min-h-24 w-full resize-y px-3 py-2"}
        value={prompt}
        placeholder="What should the agent do?"
        onChange={(e) => write(e.target.value)}
      />
      <p className="text-small text-muted">
        Use {"{{issue.title}}"} to include a value as data after your prompt.
      </p>
      <Part title="Where">
        <Line label="Folder" hint="A new worktree for each run">
          <Select
            aria-label="Folder"
            placeholder="Choose a Git folder"
            className="w-auto! max-w-64!"
            items={projects.map((p) => ({
              value: p.id,
              label: projects.some((other) => other.id !== p.id && other.name === p.name)
                ? p.path
                : p.name,
            }))}
            value={folder ?? null}
            onValueChange={choose}
          />
        </Line>
        {failure && (
          <div role="alert">
            {failure.message} <Button onClick={reload}>Retry</Button>
          </div>
        )}
        <AgentLine
          label="Model"
          from={from}
          value={value}
          onChange={(next) => {
            select(next);
            if (next.agent !== value?.agent) permit(undefined);
          }}
        />
        <Line label="Permissions">
          <Select
            aria-label="Permissions"
            placeholder="No available modes"
            value={permission ?? null}
            items={modes}
            onValueChange={permit}
          />
        </Line>
      </Part>
      <Part title="When">
        <Line label="On">
          <Switch aria-label="On" checked={enabled} onCheckedChange={enable} />
        </Line>
        <Line label="Sender">
          <Select
            aria-label="Sender"
            value={sender}
            items={[
              { value: "github", label: "GitHub" },
              { value: "other", label: "Other" },
            ]}
            onValueChange={(next) => {
              setEventNames(currentEvents());
              setEventText(undefined);
              send(next);
            }}
          />
        </Line>
        <Line label="Runs an hour">
          <Input
            aria-label="Runs an hour"
            className="w-20!"
            type="number"
            min={1}
            max={maxWebhookRuns}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </Line>
        <Line
          label="Events"
          hint={separateLines ? "One name per line" : "Separate names with commas"}
        >
          {separateLines ? (
            <textarea
              aria-label="Events"
              className={fieldLook + " w-full px-3 py-2"}
              placeholder="All events"
              value={eventText ?? eventNames.join("\n")}
              onChange={(e) => setEventText(e.target.value)}
            />
          ) : (
            <Input
              aria-label="Events"
              placeholder="All events"
              value={eventText ?? eventNames.join(", ")}
              onChange={(e) => setEventText(e.target.value)}
            />
          )}
        </Line>
        {conditions.length > 0 && (
          <p className="text-small text-muted">Every condition must match.</p>
        )}
        {conditions.map((c, i) => {
          const update = (patch: Partial<Condition>) =>
            change(conditions.map((row, j) => (i === j ? { ...row, ...patch } : row)));
          return (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={"Path " + (i + 1)}
                className="min-w-28! flex-1"
                placeholder="issue.state"
                value={c.path}
                maxLength={256}
                onChange={(e) => update({ path: e.target.value })}
              />
              <Select
                className="w-32!"
                aria-label={"Operator " + (i + 1)}
                items={operators.map((value) => ({ value, label: value.replace("-", " ") }))}
                value={c.op}
                onValueChange={(op) => update(op === "exists" ? { op, text: "" } : { op })}
              />
              {c.op !== "exists" && (
                <Input
                  aria-label={"Text " + (i + 1)}
                  className="min-w-28! flex-1"
                  maxLength={1024}
                  placeholder="open"
                  value={c.text}
                  onChange={(e) => update({ text: e.target.value })}
                />
              )}
              <Button variant="quiet" onClick={() => change(conditions.filter((_, j) => j !== i))}>
                Remove
              </Button>
            </div>
          );
        })}
        <div>
          <Button
            disabled={conditions.length >= maxWebhookConditions}
            onClick={() => change([...conditions, { path: "", op: "is", text: "" }])}
          >
            Add condition
          </Button>
        </div>
      </Part>
      {extended && (
        <Part title="Group updates">
          <Line label="Group by" hint="Leave blank to start immediately">
            <Input
              aria-label="Group by"
              placeholder="issue.id"
              value={path}
              onChange={(e) => group(e.target.value)}
            />
          </Line>
          <Line label="Wait (seconds)">
            <Input
              aria-label="Wait (seconds)"
              className="w-24!"
              type="number"
              min={10}
              max={3600}
              value={seconds}
              onChange={(e) => wait(e.target.value)}
            />
          </Line>
          <p className="text-small text-muted">
            The wait starts with the first matching delivery. The newest update with the same value
            supplies the data.
          </p>
        </Part>
      )}
      <FieldError error={error} />
      <div className="flex justify-end">
        <Button variant="primary" disabled={busy} onClick={submit}>
          Save
        </Button>
      </div>
    </fieldset>
  );
}
