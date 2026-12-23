import { useId, useState, type FormEvent } from "react";
import type { Agent, Model } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

export function AddModel({
  agent,
  models,
  locked,
  add,
}: {
  agent: Agent;
  models: readonly Model[];
  locked: boolean;
  add: (id: string, name: string) => string | null;
}) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  function submit(event: FormEvent) {
    event.preventDefault();
    const problem = add(id, name);
    setError(problem);
    if (problem === null) {
      setId("");
      setName("");
    }
  }
  return (
    <form className="flex flex-col gap-1 pt-1" onSubmit={submit} aria-label="Add a model">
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
