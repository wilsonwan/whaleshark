import {
  envNameSchema,
  maxAgentVariables,
  mcpSecretSchema,
  plainValueSchema,
  type AgentVariable,
} from "@whaleshark/protocol";
import { useId, useState, type FormEvent } from "react";
import { plainText } from "../git";
import { useSource, type Outcome } from "../sessions";
import { useEditingComputer } from "./editing";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";

const minSecretLength = 4;

interface Draft {
  name: string;
  value: string;
  secret: boolean;
  /** The listed variable the draft changes, or null for a new one. */
  editing: AgentVariable | null;
}

const blank: Draft = { name: "", value: "", secret: true, editing: null };

function nameError(draft: Draft, rows: readonly AgentVariable[]): string | null {
  if (draft.editing && !rows.some((row) => row.name === draft.editing?.name))
    return `${draft.editing.name} was removed. Your changes were not saved.`;
  if (!envNameSchema.safeParse(draft.name).success)
    return "Use up to 128 letters, digits or underscores. Start with a letter or underscore.";
  if (rows.some((row) => row.name === draft.name && row.name !== draft.editing?.name))
    return `${draft.name} is already set.`;
  return null;
}

function valueError(draft: Draft): string | null {
  if (!draft.secret)
    return plainValueSchema.safeParse(draft.value).success
      ? null
      : "A value is one line of up to 4096 characters.";
  if (Array.from(draft.value).length < minSecretLength)
    return "A secret value needs at least four characters.";
  return mcpSecretSchema.safeParse(draft.value).success
    ? null
    : "A secret value is one line of up to 16 KiB.";
}

export function EnvironmentVariables({
  description,
  rows,
  locked,
  saveFailure,
  save,
  setSecret,
}: {
  description: string;
  rows: readonly AgentVariable[];
  locked: boolean;
  /** Why the last change of the agent's preferences was not taken, if it was not. */
  saveFailure: string | null;
  /**
    Saves the plain variables and the listing of secret ones. `changed` names those that differ or
    are gone. Resolves whether it was taken.
  */
  save: (rows: AgentVariable[], changed: string[]) => Promise<boolean>;
  setSecret: (
    name: string,
    value: string | null,
    replace?: string,
  ) => Promise<Outcome<void | "replaced">>;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const source = useSource();
  const original = draft?.editing;
  const changed =
    draft &&
    (draft.name !== (original?.name ?? "") ||
      draft.value !== (original && "value" in original ? original.value : ""));
  useEditingComputer(changed ? source : null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(true);
  const [checked, setChecked] = useState(false);
  const headingId = useId();
  const disabled = locked || busy;
  const invalidName = draft && nameError(draft, rows);
  const error = draft && (invalidName ?? valueError(draft));

  async function run(action: () => Promise<boolean>) {
    setBusy(true);
    setFailure(null);
    try {
      return await action();
    } finally {
      setBusy(false);
    }
  }
  async function deleteSecret(name: string) {
    const outcome = await setSecret(name, null);
    if (!outcome.ok) setFailure(plainText(outcome.failure.message));
    return outcome.ok;
  }
  const saveRows = async (next: AgentVariable[], changed: string[]) => {
    const taken = await save(next, changed);
    setSaved(taken);
    return taken;
  };
  const remove = (row: AgentVariable) =>
    saveRows(
      rows.filter((each) => each.name !== row.name),
      [row.name],
    );

  function closeEditor() {
    setDraft(null);
    setChecked(false);
  }

  async function removeVariable(row: AgentVariable) {
    const taken = await run(() => ("value" in row ? remove(row) : deleteSecret(row.name)));
    if (taken && draft?.editing?.name === row.name) closeEditor();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setChecked(true);
    if (error || disabled) return;
    const { name, value, editing } = draft;
    if (draft.secret) {
      setDraft({ ...draft, value: "" });
      setChecked(false);
    }
    const taken = draft.secret
      ? await run(async () => {
          const replace = editing && editing.name !== name ? editing.name : undefined;
          const outcome = replace
            ? await setSecret(name, value, replace)
            : await setSecret(name, value);
          if (!outcome.ok) {
            setFailure(
              outcome.failure.message.includes(value)
                ? "The secret could not be saved."
                : plainText(outcome.failure.message),
            );
            return false;
          }
          if (replace && outcome.value !== "replaced") {
            const next = rows.filter((row) => row.name !== replace);
            if (!(await saveRows([...next, { name, secret: true }], [replace])))
              setFailure(`${name} was saved, but ${replace} could not be removed.`);
          }
          return true;
        })
      : await run(async () => {
          const taken = await saveRows(
            editing
              ? rows.map((row) => (row.name === editing.name ? { name, value } : row))
              : [...rows, { name, value }],
            editing && editing.name !== name ? [editing.name, name] : [name],
          );
          if (taken && editing && "secret" in editing) await deleteSecret(name);
          return taken;
        });
    if (taken) closeEditor();
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h4 id={headingId} className="text-ui font-medium">
        Environment variables
      </h4>
      <p className="text-small text-muted">
        {description} Folder values override agent values, which override inherited values. A secret
        value is kept in a private file on the server and is never shown again.
      </p>
      {rows.length > 0 && (
        <ul className="flex flex-col gap-1">
          {rows.map((row) => (
            <li key={row.name} className="flex flex-wrap items-center gap-2">
              <code className="font-code text-code">{row.name}</code>
              {"value" in row ? (
                <code className="min-w-0 font-code text-code wrap-anywhere text-muted">
                  {row.value || "(empty)"}
                </code>
              ) : (
                <Badge>Saved</Badge>
              )}
              <span className="ml-auto flex items-center gap-2">
                <Switch
                  label="Secret"
                  aria-label={`${row.name} is secret`}
                  checked={"secret" in row}
                  disabled={disabled}
                  onCheckedChange={(on) =>
                    setDraft({
                      name: row.name,
                      value: "value" in row ? row.value : "",
                      secret: on,
                      editing: row,
                    })
                  }
                />
                <Button
                  aria-label={`${"value" in row ? "Edit" : "Replace"} ${row.name}`}
                  disabled={disabled}
                  onClick={() =>
                    setDraft({
                      name: row.name,
                      value: "value" in row ? row.value : "",
                      secret: "secret" in row,
                      editing: row,
                    })
                  }
                >
                  {"value" in row ? "Edit" : "Replace"}
                </Button>
                <Button
                  aria-label={`Remove ${row.name}`}
                  disabled={disabled}
                  onClick={() => void removeVariable(row)}
                >
                  Remove
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {draft ? (
        <form
          aria-label={draft.editing ? `Change ${draft.editing.name}` : "New variable"}
          onSubmit={(event) => void submit(event)}
          className="flex flex-col gap-2 rounded-row border border-line p-2"
        >
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-40 flex-1 flex-col gap-1 text-small">
              Name
              <Input
                value={draft.name}
                readOnly={busy || (draft.editing !== null && "secret" in draft.editing)}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label className="flex min-w-40 flex-[2] flex-col gap-1 text-small">
              {draft.secret ? "Secret value" : "Value"}
              <Input
                type={draft.secret ? "password" : "text"}
                value={draft.value}
                readOnly={busy}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setDraft({ ...draft, value: event.target.value })}
              />
            </label>
            <Switch
              label="Secret"
              checked={draft.secret}
              disabled={disabled || (draft.editing !== null && "secret" in draft.editing)}
              onCheckedChange={(on) =>
                setDraft({ ...draft, secret: on, value: on ? draft.value : "" })
              }
            />
          </div>
          {(checked || (draft.name && invalidName)) && error && (
            <p role="alert" className="text-small text-error">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={disabled}>
              Save
            </Button>
            <Button disabled={busy} onClick={closeEditor}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <Button
          className="self-start"
          disabled={disabled || rows.length >= maxAgentVariables}
          onClick={() => setDraft(blank)}
        >
          Add variable
        </Button>
      )}
      {(failure ?? (saved ? null : saveFailure)) && (
        <p role="alert" className="text-small text-error whitespace-pre-line">
          {failure ?? saveFailure}
        </p>
      )}
    </section>
  );
}
