import { inSentence, useMachineName } from "../machines/name";
import { machineSave } from "./machine-save";
import { useRef, useState, useSyncExternalStore } from "react";
import {
  actionState,
  useConnection,
  useSource,
  useSourceState,
  type SettingsChange,
} from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Switch } from "../ui/Switch";
import { Input } from "../ui/Input";
import { MachineCaption } from "./MachineCaption";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const limits = [
  {
    field: "subagentDepth",
    name: "Maximum nesting depth",
    max: 8,
    fallback: 4,
    description: "Launch depth includes links to top-level sessions started by an agent.",
  },
  {
    field: "subagentsRunning",
    name: "Maximum running at once per session",
    max: 16,
    fallback: 4,
    description:
      "Counts direct subagents, including those holding a session open for background work.",
  },
  {
    field: "subagentFailures",
    name: "Stop after this many failed starts in a row",
    max: 10,
    fallback: 3,
    description: "Each calling session has its own count of consecutive failed starts.",
  },
] as const;

function Limit({ limit, value }: { limit: (typeof limits)[number]; value: number | undefined }) {
  const { name, description, max, field, fallback } = limit;
  const source = useSource();
  const connection = useConnection();
  const [text, edit] = useState<string>();
  const [failure, fail] = useState<string>();
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [previous, remember] = useState(value);
  if (value !== previous) {
    remember(value);
    edit(undefined);
    fail(undefined);
  }
  const disabled = !ready(connection) || pending || value === undefined;
  async function save() {
    if (
      disabled ||
      saving.current ||
      text === undefined ||
      actionState(source, connection)?.settings?.[field] !== value
    )
      return;
    const number = Number(text);
    if (!/^[1-9][0-9]?$/.test(text) || number > max) {
      fail(`Enter a whole number from 1 to ${max}.`);
      return;
    }
    edit(undefined);
    if (number === value) return;
    saving.current = true;
    setPending(true);
    try {
      const outcome = await source.updateSettings({ [field]: number } as SettingsChange);
      if (!outcome.ok) fail(outcome.failure.message);
    } catch {
      fail("Could not save this limit.");
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  return (
    <SettingsRow
      name={name}
      description={<span className="whitespace-normal">{description}</span>}
      failure={failure ?? null}
      control={(id) => (
        <Input
          className="w-18 text-center"
          aria-labelledby={id}
          inputMode="numeric"
          disabled={disabled}
          readOnly={value === undefined}
          aria-invalid={!!failure}
          aria-busy={pending}
          value={text ?? String(value ?? fallback)}
          onChange={(event) => {
            fail(undefined);
            const raw = event.target.value;
            edit(raw.length > 2 ? "" : raw);
            if (raw.length > 2) fail(`Enter a whole number from 1 to ${max}.`);
          }}
          onBlur={() => void save()}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void save();
            }
          }}
        />
      )}
    />
  );
}

const access = [
  {
    save: machineSave(),
    field: "agentSettingsAccess",
    off: "default",
    on: "widened",
    name: "Let agents propose changes to protected settings",
    description:
      "Agents may then read the default permission mode, default project trust and three subagent limits and propose changes. Every change needs your approval, even in full access. Changing a default never changes a live mode or an existing project’s trust.",
  },
  {
    save: machineSave(),
    field: "agentAnswerScope",
    off: "started",
    on: "any",
    name: "Let agents answer ordinary questions from other sessions",
    description:
      "When off, agents can only answer sessions they launched directly. When on, they can also answer other sessions on the same connection. Agents cannot answer themselves, act above their mode, or answer or dismiss approvals, secret requests, trust questions or person-only requests.",
  },
] as const;

function Access({ item }: { item: (typeof access)[number] }) {
  const source = useSource();
  const connection = useConnection();
  const { field, name, description, off, on } = item;
  const machine = inSentence(useMachineName() ?? "this connection");
  const value = useSourceState()?.settings?.[field];
  const known = value === off || value === on;
  const save = item.save(source);
  const state = useSyncExternalStore(save.subscribe, save.read);
  const pending = state === "saving";
  const disabled = pending || !known || !ready(connection);
  async function change(checked: boolean) {
    if (
      disabled ||
      save.read() === "saving" ||
      actionState(source, connection)?.settings?.[field] !== value
    )
      return;
    save.set("saving");
    try {
      const result = await source.updateSettings(
        item.field === "agentSettingsAccess"
          ? { agentSettingsAccess: checked ? item.on : item.off }
          : { agentAnswerScope: checked ? item.on : item.off },
      );
      save.set(result.ok ? "idle" : "failed");
    } catch {
      save.set("failed");
    }
  }
  return (
    <SettingsRow
      name={name}
      failure={state === "failed" ? "The server refused the change or did not confirm it." : null}
      description={
        <span className="whitespace-normal">
          {description} {!known && `Update the server on ${machine} to change this setting.`}
          {pending && <span role="status">Saving…</span>}
        </span>
      }
      control={(id) => (
        <Switch
          aria-labelledby={id}
          checked={value === on}
          disabled={disabled}
          onCheckedChange={(checked) => void change(checked)}
        />
      )}
    />
  );
}

export function AgentTools() {
  const machine = inSentence(useMachineName() ?? "this connection");
  const settings = useSourceState()?.settings;
  const source = useSource();
  const connection = useConnection();
  const [target, setTarget] = useState({ source, connection, key: 0 });
  if (source !== target.source || connection !== target.connection)
    setTarget({ source, connection, key: target.key + 1 });
  return (
    <SettingsPageBody>
      <MachineCaption />
      <SettingsGroup title="Subagent limits">
        {limits.map((limit) => (
          <Limit
            key={`${target.key}-${limit.field}`}
            limit={limit}
            value={settings?.[limit.field]}
          />
        ))}
        <p className="px-3.5 py-1.5 text-small text-muted">
          Starts over a limit are refused without queuing. Lowering a limit does not stop existing
          work.
        </p>
      </SettingsGroup>
      {limits.some((limit) => settings?.[limit.field] === undefined) && (
        <p>The server on {machine} is too old for these settings</p>
      )}
      <SettingsGroup title="Agent access">
        {access.map((item) => (
          <Access key={target.key + item.field} item={item} />
        ))}
        <p className="px-3.5 py-1.5 text-small text-muted">
          Even with both switches on, agent tools cannot read or change either switch, grant
          themselves authority, manage MCP servers or their switches (including their own), import
          servers, sign in or retrieve credentials. These rules apply to agent tools. A program
          running as your user may still access your files.
        </p>
      </SettingsGroup>
    </SettingsPageBody>
  );
}
