import { useId, useState, type ReactNode } from "react";
import { useConnection } from "../sessions/data";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { checkDraft, type EntryDraft, type FieldErrors } from "./fields";
import { useMachinesStore } from "./context";
import type { EntryField, MachineSummary } from "./interface";
import { leaveMachine } from "./memory";

const fromConfiguration = "From your SSH configuration";

function draftOf(machine: MachineSummary | undefined): EntryDraft {
  return {
    name: machine?.name ?? "",
    host: machine?.host ?? "",
    user: machine?.user ?? "",
    port: machine?.port === undefined ? "" : String(machine.port),
    identityFile: machine?.identityFile ?? "",
    connectAtStart: machine?.connectAtStart ?? true,
  };
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error: string | undefined;
  children: (props: {
    id: string;
    "aria-describedby": string | undefined;
    "aria-invalid": true | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-small font-medium">
        {label}
      </label>
      {children({
        id,
        "aria-describedby": error ? errorId : undefined,
        "aria-invalid": error ? true : undefined,
      })}
      {error ? (
        <p id={errorId} className="text-small text-error wrap-anywhere">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
  The dialog that adds a connection, or edits one when it is given the machine. Each field is
  checked as the person types, and its message shows under it once the field has been touched.
  What the desktop app refuses shows under the field it names.
*/
export function ConnectionDialog({
  machine,
  others,
  onClose,
}: {
  /** The connection being edited. Missing to add one. */
  machine?: MachineSummary;
  /** The names of the other saved connections. */
  others: readonly string[];
  onClose: () => void;
}) {
  const store = useMachinesStore();
  const status = useConnection();
  const [draft, setDraft] = useState(() => draftOf(machine));
  const [touched, setTouched] = useState<ReadonlySet<EntryField>>(new Set());
  const [refused, setRefused] = useState<FieldErrors & { form?: string }>({});
  const [saving, setSaving] = useState(false);
  const { errors, formError, entry } = checkDraft(draft, others, machine?.id);
  const formId = useId();

  const change = (field: EntryField, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setTouched((current) => new Set(current).add(field));
    setRefused((current) => {
      const next = { ...current };
      delete next[field];
      delete next.form;
      return next;
    });
  };
  const shown = (field: EntryField) =>
    refused[field] ?? (touched.has(field) ? errors[field] : undefined);

  const save = async () => {
    if (!store || !entry || saving) return;
    setSaving(true);
    const from = status.source === "server" ? status.state.machine : undefined;
    // A new connection becomes the chosen machine, which closes the open conversation.
    if (!machine && from) leaveMachine(from);
    const result = await store.desktop.save(entry);
    setSaving(false);
    if (result.ok) {
      onClose();
    } else if (result.field) {
      setRefused({ [result.field]: result.message });
    } else {
      setRefused({ form: result.message });
    }
  };

  const problem = formError ?? refused.form;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={machine ? "Edit connection" : "Add a connection"}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="primary" type="submit" form={formId} disabled={!entry || saving}>
            Save
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {problem ? (
          <p role="alert" className="text-small text-error wrap-anywhere">
            {problem}
          </p>
        ) : null}
        <Field label="Name" error={shown("name")}>
          {(props) => (
            <Input
              {...props}
              value={draft.name}
              placeholder={draft.host.trim() || undefined}
              onChange={(event) => change("name", event.target.value)}
            />
          )}
        </Field>
        <Field label="Host" error={shown("host")}>
          {(props) => (
            <Input
              {...props}
              mono
              value={draft.host}
              onChange={(event) => change("host", event.target.value)}
            />
          )}
        </Field>
        <Field label="User" error={shown("user")}>
          {(props) => (
            <Input
              {...props}
              mono
              value={draft.user}
              placeholder={fromConfiguration}
              onChange={(event) => change("user", event.target.value)}
            />
          )}
        </Field>
        <Field label="Port" error={shown("port")}>
          {(props) => (
            <Input
              {...props}
              mono
              inputMode="numeric"
              value={draft.port}
              placeholder={fromConfiguration}
              onChange={(event) => change("port", event.target.value)}
            />
          )}
        </Field>
        <Field label="Identity file" error={shown("identityFile")}>
          {(props) => (
            <Input
              {...props}
              mono
              value={draft.identityFile}
              placeholder={fromConfiguration}
              onChange={(event) => change("identityFile", event.target.value)}
            />
          )}
        </Field>
        <Switch
          label="Connect when Whaleshark starts"
          checked={draft.connectAtStart}
          onCheckedChange={(checked) =>
            setDraft((current) => ({ ...current, connectAtStart: checked }))
          }
        />
      </form>
    </Dialog>
  );
}
