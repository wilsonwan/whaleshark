import { machineIconOf, type MachineIcon } from "@whaleshark/protocol";
import { useId, useState } from "react";
import {
  ready,
  type ConnectionStatus,
  useConnection,
  useSource,
  useSourceState,
} from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { useFallbackIcon } from "./ConnectionIcon";
import { Field } from "./Field";
import { nameProblem } from "./fields";
import { IconField } from "./IconField";
import { inSentence } from "./name";
import { UpdateHere } from "../connection";

function blocked(connection: ConnectionStatus, name: string): string | null {
  if (connection.source === "sample") return null;
  const outdated =
    connection.tooOld ||
    (connection.state.state === "not-installed" && connection.state.reason !== "missing") ||
    (ready(connection) && connection.icon === undefined);
  if (outdated) return `The server on ${inSentence(name)} is too old to change its name and icon.`;
  return ready(connection) ? null : "Connect to change its name and icon.";
}

export function IdentityDialog({
  machine,
  name,
  onClose,
}: {
  machine: string;
  name: string;
  onClose: () => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const saved = useSourceState()?.settings?.displayName ?? "";
  const [typed, setTyped] = useState<string>();
  const [pickedIcon, setPickedIcon] = useState<MachineIcon | "">();
  const fallback = useFallbackIcon(machine);
  const [failure, setFailure] = useState<string>();
  const [saving, setSaving] = useState(false);
  const formId = useId();
  const value = typed ?? saved;
  const problem = nameProblem(value.trim());
  const reason = blocked(connection, name);
  const server = connection.source === "server" ? connection : undefined;

  async function save() {
    if (saving || problem || reason) return;
    setSaving(true);
    setFailure(undefined);
    const result = await source.updateSettings({
      displayName: value.trim(),
      ...(pickedIcon !== undefined && { displayIcon: pickedIcon }),
    });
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
      title={`Name and icon of ${inSentence(name)}`}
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
          <div className="flex flex-col items-start gap-2">
            <p role="status" className="wrap-anywhere">
              {reason}
            </p>
            <UpdateHere machine={machine} />
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <Field label="Name" error={problem ?? failure}>
              {(props) => (
                <Input
                  {...props}
                  value={value}
                  placeholder={server?.hostName}
                  onChange={(event) => {
                    setTyped(event.target.value);
                    setFailure(undefined);
                  }}
                />
              )}
            </Field>
            <IconField
              value={pickedIcon ?? server?.icon ?? ""}
              detected={machineIconOf({ detectedIcon: server?.detectedIcon }) ?? fallback}
              onChange={(icon) => {
                setPickedIcon(icon);
                setFailure(undefined);
              }}
            />
          </div>
        )}
      </form>
    </Dialog>
  );
}
