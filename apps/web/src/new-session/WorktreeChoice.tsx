import { useEffect, useRef } from "react";
import { machineOf } from "../composer/drafts";
import { plainText } from "../git/paths";
import { useSource, useConnection, type Base, type Bases } from "../sessions/data";
import { startFailure } from "../sessions/worktree-actions";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { WorktreeInput } from "../worktrees/WorktreeInput";
import { BasePicker, BasesStatus, basesFailure, useBases } from "../worktrees/Bases";

import { remember, useMemory, type WorktreeChoice } from "./memory";

export function offered(bases: Bases, base: Base) {
  if (base.kind === "current") return bases.current.commit !== null;
  const fallback = bases.default;
  if (base.kind === "local")
    return (
      (fallback.kind === "local" && fallback.branch === base.branch) ||
      bases.local.some((entry) => entry.branch === base.branch)
    );
  const matches = (entry: { remote: string; branch: string }) =>
    entry.remote === base.remote && entry.branch === base.branch;
  return (fallback.kind === "remote" && matches(fallback)) || bases.remote.some(matches);
}

export function useWorktreeChoice(project: string | null, starting: boolean) {
  const source = useSource();
  const connection = useConnection();
  const machine = machineOf(connection);
  const { bases, failure, reload } = useBases(project, "new-session");
  const { choice: stored } = useMemory();
  const choice =
    stored?.source === source && stored.project === project && stored.machine === machine
      ? stored
      : undefined;
  const byDefault = bases?.defaults.worktreeByDefault;
  useEffect(() => {
    if (byDefault && !choice) {
      remember({
        choice: {
          source,
          machine,
          project,
          checked: true,
          fromDefault: true,
          base: null,
          branch: "",
        },
      });
    } else if (byDefault === false && choice?.fromDefault) {
      remember({ choice: undefined });
    }
  }, [byDefault, choice, source, machine, project]);
  const checked = choice?.checked ?? byDefault ?? false;
  const selected =
    choice?.base && bases && offered(bases, choice.base) ? choice.base : bases?.default;
  const base =
    selected?.kind === "remote" ? { ...selected, fetch: selected.fetch !== false } : selected;
  const name = choice?.branch ?? "";
  const branch = name.trim();
  const field = useRef<HTMLInputElement>(null);
  const worktree = checked && base ? { base, ...(branch && { branch }) } : undefined;
  const error = worktree && startFailure(worktree);
  const usable = bases && base && (base.kind !== "current" || bases.current.commit !== null);
  const ready = checked ? !!usable && !error : !!(bases || failure);
  const update = (change: Partial<WorktreeChoice>) =>
    remember({
      choice: {
        source,
        project,
        machine,
        checked,
        base: choice?.base ?? null,
        branch: name,
        ...change,
      },
    });
  const controls = (
    <>
      <Checkbox
        label="Worktree"
        aria-label="Worktree"
        checked={checked}
        disabled={starting || !bases}
        aria-description={failure ? plainText(basesFailure(failure)) : undefined}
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
            <WorktreeInput
              ref={field}
              aria-label="Branch"
              placeholder="Named from your message"
              value={name}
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
  return { controls, worktree, ready, field, choice, connection, bases };
}
