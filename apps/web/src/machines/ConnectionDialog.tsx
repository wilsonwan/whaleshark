import type { ListedComputer } from "@whaleshark/protocol";
import { useId, useRef, useLayoutEffect, useState } from "react";
import { useDesktop } from "../connection";
import { GuideLink } from "../help";
import { focusWhenUncovered } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { Field } from "./Field";
import { noteAdded } from "./added";
import { checkDraft, type EntryDraft, type FieldErrors } from "./fields";
import { useMachines, useMachinesStore } from "./context";
import type { EntryField, MachineSummary } from "./interface";

const fromConfiguration = "From your SSH configuration";

function draftOf(machine: MachineSummary | undefined): EntryDraft {
  return {
    host: machine?.host ?? "",
    user: machine?.user ?? "",
    port: machine?.port === undefined ? "" : String(machine.port),
    identityFile: machine?.identityFile ?? "",
    connectAtStart: machine?.connectAtStart ?? true,
  };
}

function draftFor({ user, addresses }: ListedComputer): EntryDraft {
  const address = addresses[0]?.address ?? "";
  return {
    ...draftOf(undefined),
    host: address.includes(":") ? `[${address}]` : address,
    user,
    port: String(addresses[0]?.port ?? ""),
  };
}

export function ConnectionDialog({
  machine,
  listed,
  inline = false,
  others = 0,
  onClose,
}: {
  machine?: MachineSummary;
  /** The computer of the person's list to sign in to by hand. */
  listed?: ListedComputer;
  inline?: boolean;
  /** The number of connections saved besides this one. */
  others?: number;
  onClose: () => void;
}) {
  const { sshMultiplexing } = useDesktop();
  const store = useMachinesStore();
  const [draft, setDraft] = useState(() => (listed ? draftFor(listed) : draftOf(machine)));
  const [touched, setTouched] = useState<ReadonlySet<EntryField>>(new Set());
  const [refused, setRefused] = useState<FieldErrors & { form?: string }>({});
  const [saving, setSaving] = useState(false);
  const { errors, formError, entry } = checkDraft(draft, others, machine?.id, sshMultiplexing);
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
    const result = await store.desktop.save(
      listed ? { ...entry, expected: { name: listed.name, hostKeys: listed.hostKeys } } : entry,
    );
    setSaving(false);
    if (result.ok) {
      if (!machine) noteAdded(result.id, inline);
      onClose();
    } else if (result.field) {
      setRefused({ [result.field]: result.message });
    } else {
      setRefused({ form: result.message });
    }
  };

  const problem = formError ?? refused.form;
  const host = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (inline && host.current) focusWhenUncovered(host.current);
  }, [inline]);
  const form = (
    <form
      id={formId}
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {listed ? (
        <p className="wrap-anywhere">
          Before you type a password, Whaleshark shows the fingerprint of the computer that answers.
          Go on only if it is the one on {listed.name}.
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {problem}
        </p>
      ) : null}
      <Field label="Host" error={shown("host")}>
        {(props) => (
          <Input
            {...props}
            ref={host}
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
            placeholder={
              sshMultiplexing === false ? "C:\\Users\\me\\.ssh\\id_ed25519" : fromConfiguration
            }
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
      <GuideLink page="docs/connect-a-computer.md">How to connect a computer</GuideLink>
    </form>
  );
  const submit = (
    <Button variant="primary" type="submit" form={formId} disabled={!entry || saving}>
      Save
    </Button>
  );
  if (inline)
    return (
      <div
        className="flex flex-col gap-4"
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
      >
        {form}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          {submit}
        </div>
      </div>
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        machine
          ? "Edit connection"
          : listed
            ? `Connect to ${listed.name} by hand`
            : "Add a connection"
      }
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          {submit}
        </>
      }
    >
      {form}
    </Dialog>
  );
}

export function FirstConnection() {
  const { storeProblem } = useMachines();
  const [open, setOpen] = useState(true);
  const add = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) add.current?.focus();
  }, [open]);
  return (
    <div className="min-h-0 overflow-y-auto px-5 py-4">
      <section className="mx-auto flex max-w-110 flex-col gap-4">
        <h1 className="text-title font-semibold">Add a connection</h1>
        <p className="text-muted">
          Whaleshark on Windows works with servers on your other computers over SSH.
        </p>
        {storeProblem && (
          <p role="status" className="text-error">
            {storeProblem}
          </p>
        )}
        {open ? (
          <ConnectionDialog inline onClose={() => setOpen(false)} />
        ) : (
          <Button ref={add} variant="primary" onClick={() => setOpen(true)}>
            Add a connection…
          </Button>
        )}
      </section>
    </div>
  );
}
