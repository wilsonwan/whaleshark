import { clientPathSchema, folderNameSchema } from "@whaleshark/protocol";
import { useState } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import type { SessionSource } from "./data";

interface Target {
  source: SessionSource;
  session: string;
}

export function useMakeFolder() {
  const [target, show] = useState<Target | null>(null);
  return {
    show,
    dialog: target && <MakeFolder {...target} close={() => show(null)} />,
  };
}

function MakeFolder({ source, session, close }: Target & { close: () => void }) {
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function save() {
    setBusy(true);
    const result = await source.createProject({
      session,
      name: name.trim(),
      ...(parent.trim() && { parent: parent.trim() }),
    });
    if (result.ok) close();
    else {
      setBusy(false);
      setFailure(result.failure.message);
    }
  }
  return (
    <Dialog
      open
      title="Make it a folder"
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              busy ||
              !folderNameSchema.safeParse(name.trim()).success ||
              (!!parent.trim() && !clientPathSchema.safeParse(parent.trim()).success)
            }
            onClick={() => void save()}
          >
            Make it a folder
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-small">
        <label className="flex flex-col gap-1">
          Name
          <Input value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          Parent folder
          <Input
            value={parent}
            disabled={busy}
            placeholder="Default folder"
            onChange={(event) => setParent(event.target.value)}
          />
        </label>
        {failure && (
          <p role="alert" className="text-danger">
            {failure}
          </p>
        )}
      </div>
    </Dialog>
  );
}
