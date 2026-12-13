import { useRef, useState } from "react";
import { useConnection, useSource, useSourceState, type SettingsChange } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Input } from "../ui/Input";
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
      connection !== source.getConnection() ||
      source.getState()?.settings?.[field] !== value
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

export function AgentTools() {
  const settings = useSourceState()?.settings;
  const source = useSource();
  const connection = useConnection();
  const [target, setTarget] = useState({ source, connection, key: 0 });
  if (source !== target.source || connection !== target.connection)
    setTarget({ source, connection, key: target.key + 1 });
  return (
    <SettingsPageBody>
      <SettingsGroup title="Subagent limits">
        {limits.map((limit) => (
          <Limit
            key={`${target.key}-${limit.field}`}
            limit={limit}
            value={settings?.[limit.field]}
          />
        ))}
      </SettingsGroup>
      <p className="text-small text-muted">
        Starts over a limit are refused without queuing. Lowering a limit does not stop existing
        work.
      </p>
      {limits.some((limit) => settings?.[limit.field] === undefined) && (
        <p>This machine’s server is too old for these settings</p>
      )}
    </SettingsPageBody>
  );
}
