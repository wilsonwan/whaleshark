import { Folder, GitBranch } from "lucide-react";
import { useEffect, useMemo } from "react";
import { machineOf } from "../composer/drafts";
import { useSource, useConnection, type Base, type Bases } from "../sessions";
import { startFailure } from "../sessions/worktree-actions";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { Select } from "../ui/Select";
import { firstCommit } from "../git";
import { BasePicker, BasesStatus, needsFirstCommit, useBases } from "../worktrees/Bases";

import { remember, useMemory, type WorktreeChoice } from "./memory";
import { useSavedSetting } from "../saved-settings/store";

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

const places = [
  { value: "folder", label: "In the folder", icon: <Folder /> },
  { value: "worktree", label: "In a new worktree", icon: <GitBranch /> },
] as const;

/** `proposed` is the base an issue or a pull request gave, `null` for the usual one. */
export function useWorktreeChoice(
  project: string | null,
  starting: boolean,
  proposed?: Base | null,
  comparing = false,
) {
  const source = useSource();
  const connection = useConnection();
  const machine = machineOf(connection);
  const { bases, failure, reload } = useBases(project, "new-session");
  const { choice: stored } = useMemory();
  const proposal = useMemo(
    () =>
      proposed === undefined
        ? undefined
        : { source, project, machine, checked: true, base: proposed },
    [source, project, machine, proposed],
  );
  const choice: WorktreeChoice | undefined =
    stored?.source === source && stored.project === project && stored.machine === machine
      ? stored
      : proposal;
  const needsCommit = bases !== null && needsFirstCommit(bases);
  const byDefault = needsCommit ? false : bases?.defaults.worktreeByDefault;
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
        },
      });
    } else if (byDefault === false && choice?.fromDefault) {
      remember({ choice: undefined });
    }
  }, [byDefault, choice, source, machine, project]);
  const normal = !needsCommit && (choice?.checked ?? byDefault ?? false);
  const checked = comparing || normal;
  const requested = choice?.base;
  const fromPull =
    proposed?.kind === "remote" &&
    requested?.kind === "remote" &&
    requested.remote === proposed.remote &&
    requested.branch === proposed.branch;
  const selected =
    requested && bases && (fromPull || offered(bases, requested)) ? requested : bases?.default;
  const [fetchBeforeWorktree, setFetchBeforeWorktree] = useSavedSetting("newSession.fetchFirst");
  const base = useMemo(
    () => (selected?.kind === "remote" ? { ...selected, fetch: fetchBeforeWorktree } : selected),
    [selected, fetchBeforeWorktree],
  );
  const worktree = checked && base ? { base } : undefined;
  const error = worktree && startFailure(worktree);
  const usable = bases && base && (base.kind !== "current" || bases.current.commit !== null);
  const ready = checked ? !needsCommit && !!usable && !error : !!(bases || failure);
  const update = (change: Partial<WorktreeChoice>) =>
    remember({
      choice: {
        source,
        project,
        machine,
        checked: normal,
        base: choice?.base ?? null,
        ...change,
      },
    });
  const controls = project !== null && (
    <>
      <div className="@container w-56 max-w-full min-w-0">
        {comparing ? (
          <span className="text-small">New worktree for each model</span>
        ) : (
          <Select
            aria-label="Folder or worktree"
            items={places}
            icon={checked ? <GitBranch /> : <Folder />}
            value={checked ? "worktree" : "folder"}
            disabled={starting || !bases || needsCommit}
            onValueChange={(place) => update({ checked: place === "worktree" })}
          />
        )}
      </div>
      {needsCommit ? (
        <span className="text-small text-muted">{firstCommit}</span>
      ) : !bases ? (
        <>
          <BasesStatus failure={failure} reload={reload} />
          {!comparing && checked && failure && (
            <Button onClick={() => update({ checked: false })}>Use the folder</Button>
          )}
        </>
      ) : checked && base ? (
        <>
          <BasePicker
            searchable
            bases={bases}
            value={base}
            disabled={starting}
            onChange={(base) => update({ base })}
          />
          {comparing && base.kind === "remote" && (
            <Switch
              label="Fetch first"
              checked={fetchBeforeWorktree}
              onCheckedChange={(checked) => setFetchBeforeWorktree(checked)}
            />
          )}
          {error && (
            <span role="alert" className="text-small text-error">
              {error.message}
            </span>
          )}
        </>
      ) : null}
    </>
  );
  /** Keeps the place for the next message, without the base that only this one came with. */
  const letGoOfProposal = () => {
    if (proposed === undefined || !choice) return;
    remember({
      choice: { ...choice, checked, base: fromPull || choice === proposal ? null : choice.base },
    });
  };
  return {
    controls,
    worktree,
    ready,
    fetchBeforeWorktree,
    choice,
    connection,
    bases,
    letGoOfProposal,
  };
}
