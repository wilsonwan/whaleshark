import {
  agentLaunch,
  agentLaunchFeature,
  localAbsolutePath,
  maxAgentVariables,
  plainValueSchema,
  usualCommands,
  type AgentLaunch,
  type AgentVariable,
} from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { hasFeature, ready, useConnection, useSource } from "../sessions";
import { useEditingComputer } from "../settings";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

export function LaunchSettings({
  agent,
  computer,
  locked,
  recheck,
}: {
  agent: string;
  computer?: string;
  locked: boolean;
  recheck: () => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const supported =
    Object.hasOwn(usualCommands, agent) && hasFeature(connection, agentLaunchFeature);
  const [saved, setSaved] = useState<AgentLaunch>();
  const [draft, setDraft] = useState<AgentLaunch>();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  useEditingComputer(draft ? source : null);
  useEffect(() => {
    if (!supported) return;
    let current = true;
    void source.getLaunch(agent).then((result) => {
      if (!current) return;
      if (result.ok) setSaved(result.value);
      else setFailure(result.failure.message);
    });
    return () => {
      current = false;
    };
  }, [source, agent, supported]);
  if (!supported && (ready(connection) || !saved)) return null;
  const value = draft ?? saved;
  if (!value) return failure ? <p role="alert">{failure}</p> : null;
  const { command, args } = value;
  function edit(next: AgentLaunch | undefined) {
    setDraft(next);
    setFailure("");
  }
  const invalid = !agentLaunch.safeParse(value).success;
  const disabled = locked || busy || !supported || !ready(connection);
  async function save(next: AgentLaunch) {
    setBusy(true);
    const result = await source.setLaunch({ agent, ...next });
    setBusy(false);
    if (!result.ok) return setFailure(result.failure.message);
    setSaved(result.value);
    edit(undefined);
    recheck();
  }
  return (
    <section aria-label="Launch settings" className="flex flex-col gap-2">
      <label className="flex flex-col gap-1">
        Command
        <Input
          mono
          placeholder={usualCommands[agent as keyof typeof usualCommands]}
          value={command ?? ""}
          disabled={busy}
          onChange={(e) => edit({ command: e.target.value || null, args })}
        />
      </label>
      <p className="text-small text-muted">
        Use a program name or an absolute path. Leave blank for automatic discovery.
      </p>
      <h4 className="text-ui font-medium">Arguments</h4>
      {args.map((arg, index) => (
        <div key={index} className="flex items-center gap-2">
          <Input
            mono
            aria-label={`Argument ${index + 1}`}
            value={arg}
            disabled={busy}
            onChange={(e) => edit({ command, args: args.toSpliced(index, 1, e.target.value) })}
          />
          <Button
            aria-label={`Remove argument ${index + 1}`}
            disabled={busy}
            onClick={() => edit({ command, args: args.toSpliced(index, 1) })}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        className="self-start"
        disabled={busy || args.length >= 64}
        onClick={() => edit({ command, args: [...args, ""] })}
      >
        Add argument
      </Button>
      <p className="text-small text-muted">
        Saving lets {computer ?? "this computer"} run this program. Each argument is passed
        literally, including spaces and quotes.
      </p>
      {invalid && (
        <p role="alert">
          Use a program name or local absolute path and up to 4096 characters per field, without
          control characters.
        </p>
      )}
      {failure && (
        <p role="alert" className="text-small text-error">
          {failure}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={disabled || !draft || invalid}
          onClick={() => void save(value)}
        >
          Save
        </Button>
        <Button disabled={busy || !draft} onClick={() => edit(undefined)}>
          Cancel
        </Button>
        <Button
          disabled={busy || (!command && !args.length)}
          onClick={() => edit({ command: null, args: [] })}
        >
          Reset to defaults
        </Button>
      </div>
    </section>
  );
}

export function SettingsFolder({
  agent,
  rows,
  locked,
  save,
}: {
  agent: string;
  rows: AgentVariable[];
  locked: boolean;
  save: (rows: AgentVariable[], changed: string[]) => Promise<boolean>;
}) {
  const name =
    agent === "codex" ? "CODEX_HOME" : agent === "claudecode" ? "CLAUDE_CONFIG_DIR" : null;
  const current = rows.find((row) => row.name === name);
  const [draft, setDraft] = useState<string>();
  const source = useSource();
  useEditingComputer(draft !== undefined ? source : null);
  if (!name) return null;
  if (current && "secret" in current)
    return <p>Settings folder is managed by the saved secret {name}.</p>;
  const path = draft ?? current?.value ?? "";
  const invalid =
    path !== "" && (!localAbsolutePath(path) || !plainValueSchema.safeParse(path).success);
  async function change(key: string, value: string) {
    const kept = rows.filter((row) => row.name !== key);
    if (await save(value ? [...kept, { name: key, value }] : kept, [key])) setDraft(undefined);
  }
  return (
    <section className="flex flex-col gap-2">
      <label>
        Settings folder
        <Input
          mono
          value={path}
          placeholder="Default"
          disabled={locked}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <p className="text-small text-muted">{name} holds settings, sign-in and sessions.</p>
      {invalid && <p role="alert">Enter an absolute local path of up to 4096 characters.</p>}
      <div className="flex gap-2">
        <Button
          disabled={locked || invalid || !path || (!current && rows.length >= maxAgentVariables)}
          onClick={() => void change(name, path)}
        >
          Save folder
        </Button>
        <Button disabled={locked || (!current && !draft)} onClick={() => void change(name, "")}>
          Use default folder
        </Button>
      </div>
    </section>
  );
}
