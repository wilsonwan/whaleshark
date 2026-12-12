import { useRef, useState } from "react";
import { machineOf } from "../composer/drafts";
import { useSource, useConnection, type Base } from "../sessions/data";
import { startFailure } from "../sessions/worktree-actions";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Input } from "../ui/Input";
import { BasePicker, BasesStatus, basesFailure, useBases } from "../worktrees/Bases";

export function useWorktreeChoice(project: string | null, starting: boolean) {
  const source = useSource();
  const connection = useConnection();
  const machine = machineOf(connection);
  const { bases, failure, reload } = useBases(project, true);
  const initial = {
    source,
    project,
    machine,
    checked: undefined as boolean | undefined,
    base: null as Base | null,
    branch: "",
  };
  const [choice, setChoice] = useState(initial);
  if (choice.source !== source || choice.project !== project || choice.machine !== machine)
    setChoice(initial);
  const checked = choice.checked ?? bases?.defaults.worktreeByDefault ?? false;
  const selected = choice.base ?? bases?.default;
  const base =
    selected?.kind === "remote" ? { ...selected, fetch: selected.fetch !== false } : selected;
  const branch = choice.branch.trim();
  const field = useRef<HTMLInputElement>(null);
  const worktree = checked && base ? { base, ...(branch && { branch }) } : undefined;
  const error = worktree && startFailure(worktree);
  const usable = bases && base && (base.kind !== "current" || bases.current.commit !== null);
  const ready = checked ? !!usable && !error : !!(bases || failure);
  const update = (change: Partial<typeof choice>) => setChoice({ ...choice, checked, ...change });
  const controls = (
    <>
      <Checkbox
        label="Worktree"
        aria-label="Worktree"
        checked={checked}
        disabled={starting || !bases}
        aria-description={failure ? basesFailure(failure) : undefined}
        onCheckedChange={(checked) => update({ checked })}
      />
      {!bases ? (
        <>
          <BasesStatus failure={failure} reload={reload} />
          {checked && failure && (
            <Button onClick={() => update({ checked: false })}>Use project folder</Button>
          )}
        </>
      ) : checked && base ? (
        <>
          <BasePicker
            bases={bases}
            value={base}
            disabled={starting}
            onChange={(base) => update({ base })}
          />
          {base.kind === "remote" && (
            <Checkbox
              label="Fetch first"
              checked={base.fetch !== false}
              disabled={starting}
              onCheckedChange={(fetch) => update({ base: { ...base, fetch } })}
            />
          )}
          <div className="flex w-56 max-w-full flex-col">
            <Input
              ref={field}
              mono
              aria-label="Branch"
              placeholder="Named from your message"
              value={choice.branch}
              readOnly={starting}
              onChange={(e) => update({ branch: e.currentTarget.value })}
            />
            {error && (
              <span role="alert" className="text-small text-error">
                {error.message}
              </span>
            )}
          </div>
        </>
      ) : null}
    </>
  );
  return { controls, worktree, ready, field, choice, connection };
}
