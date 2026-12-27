import { useId, useState, type FormEvent } from "react";
import { useSource, type Agent, type Model } from "../sessions";
import { useEditingComputer } from "../settings";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

export function useModelDraft() {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const source = useSource();
  useEditingComputer(id || name ? source : null);
  return { id, setId, name, setName };
}

export function AddModel({
  draft,
  agent,
  models,
  locked,
  add,
}: {
  draft: ReturnType<typeof useModelDraft>;
  agent: Agent;
  models: readonly Model[];
  locked: boolean;
  add: (id: string, name: string) => string | Promise<boolean>;
}) {
  const { id, setId, name, setName } = draft;
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  async function submit(event: FormEvent) {
    event.preventDefault();
    const result = add(id, name);
    if (typeof result === "string") return setError(result);
    setError(null);
    if (await result) {
      setId("");
      setName("");
    }
  }
  return (
    <form
      className="flex flex-col gap-1 pt-1"
      onSubmit={(event) => void submit(event)}
      aria-label="Add a model"
    >
      <span className="text-small font-medium">Add a model</span>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          mono
          className="flex-1 basis-40"
          aria-label={`Model id for ${agent.name}`}
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          placeholder="Model id"
          value={id}
          disabled={locked}
          onChange={(event) => {
            setId(event.target.value);
            setError(null);
          }}
        />
        <Input
          className="flex-1 basis-40"
          aria-label="Display name, optional"
          placeholder="Display name (optional)"
          value={name}
          disabled={locked}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" disabled={locked || !id.trim()}>
          Add
        </Button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-small text-error">
          {error}
        </p>
      )}
      {models.length === 0 && !error && (
        <p className="text-small text-muted">
          A model you add here shows in the picker and can start sessions.
        </p>
      )}
    </form>
  );
}
