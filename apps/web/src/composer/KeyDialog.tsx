import { envNameSchema, maskKey, type KeyMatch } from "@whaleshark/protocol";
import { useId, useState, type FormEvent } from "react";
import { plainText } from "../git/paths";
import { useSource, useSourceState } from "../sessions/data";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";

export interface PastedKey {
  match: KeyMatch;
  project: string;
}

const nameRule = "A name starts with a letter or _ and holds only letters, digits and _.";

export function KeyDialog({
  pasted,
  pasteAsIs,
  stored,
  cancel,
}: {
  pasted: PastedKey | null;
  pasteAsIs: () => void;
  /** Called with the name once the value is saved. */
  stored: (name: string) => void;
  cancel: () => void;
}) {
  return (
    <Dialog
      open={pasted !== null}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      title="That looks like a key"
      description="It's kept in a private file on the server as a secret variable of this project instead of going into the chat. The message gets a reference to it, and agents in this project can use it from their next run."
    >
      {pasted && (
        <KeyForm key={pasted.match.key} pasted={pasted} pasteAsIs={pasteAsIs} stored={stored} />
      )}
    </Dialog>
  );
}

function KeyForm({
  pasted,
  pasteAsIs,
  stored,
}: {
  pasted: PastedKey;
  pasteAsIs: () => void;
  stored: (name: string) => void;
}) {
  const source = useSource();
  const project = useSourceState()?.projects.find((row) => row.id === pasted.project);
  const [name, setName] = useState(pasted.match.shape.name);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const hintId = useId();
  const valid = envNameSchema.safeParse(name).success;
  const taken = valid && (project?.env ?? []).some((row) => row.name === name);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setFailure(null);
    const outcome = await source.setProjectSecret(pasted.project, name, pasted.match.key);
    setBusy(false);
    if (outcome.ok) stored(name);
    else setFailure(plainText(outcome.failure.message));
  }

  return (
    <form
      aria-label="Store the key"
      className="flex flex-col gap-3"
      onSubmit={(event) => void submit(event)}
    >
      <code aria-label="Key" className="font-code text-code wrap-anywhere">
        {maskKey(pasted.match)}
      </code>
      <label className="flex flex-col gap-1 text-small">
        Variable name
        <Input
          value={name}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!valid}
          aria-describedby={hintId}
          onChange={(event) => {
            setName(event.target.value);
            setFailure(null);
          }}
        />
      </label>
      <p id={hintId} className="text-small text-muted empty:hidden">
        {!valid
          ? nameRule
          : taken
            ? `${name} is already set. Its saved value will be replaced.`
            : ""}
      </p>
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button disabled={busy} onClick={pasteAsIs}>
          Paste as is
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !valid}>
          Store as variable
        </Button>
      </div>
    </form>
  );
}
