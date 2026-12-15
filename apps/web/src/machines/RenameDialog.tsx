import { useId, useState } from "react";
import type { ConnectionStatus } from "../sessions/data";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Field } from "./Field";
import { nameProblem } from "./fields";
import { inSentence } from "./name";

function blocked(connection: ConnectionStatus, name: string): string | null {
  if (connection.source === "sample") return null;
  const outdated =
    connection.tooOld ||
    (connection.state.state === "not-installed" && connection.state.reason !== "missing") ||
    (ready(connection) && connection.hostName === undefined);
  if (outdated) return `Update the server on ${inSentence(name)} to rename it.`;
  return ready(connection) ? null : "Connect to rename it.";
}

export function RenameDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const source = useSource();
  const connection = useConnection();
  const saved = useSourceState()?.settings?.displayName ?? "";
  const [typed, setTyped] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [saving, setSaving] = useState(false);
  const formId = useId();
  const value = typed ?? saved;
  const problem = nameProblem(value.trim());
  const reason = blocked(connection, name);
  const hostName = connection.source === "server" ? connection.hostName : undefined;

  async function save() {
    if (saving || problem || reason) return;
    setSaving(true);
    setFailure(undefined);
    const result = await source.updateSettings({ displayName: value.trim() });
    setSaving(false);
    if (result.ok) onClose();
    else setFailure(result.failure.message);
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Rename ${name}`}
      description="Shown on every device that connects to it. The host name does not change."
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={saving || !!problem || !!reason}
          >
            Save
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {reason ? (
          <p role="status" className="wrap-anywhere">
            {reason}
          </p>
        ) : (
          <Field label="Name" error={problem ?? failure}>
            {(props) => (
              <Input
                {...props}
                value={value}
                placeholder={hostName}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setFailure(undefined);
                }}
              />
            )}
          </Field>
        )}
      </form>
    </Dialog>
  );
}
