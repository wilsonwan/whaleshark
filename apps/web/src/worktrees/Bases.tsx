import { BranchSearch } from "../git";
import { useEffect, useState } from "react";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import {
  useConnection,
  useSourceState,
  useSource,
  type Base,
  type Bases,
  type SessionSource,
  type WorktreeDefaults,
  ok,
  type Failure,
  type Outcome,
} from "../sessions";
import { Button } from "../ui/Button";
import { Select, type SelectItem } from "../ui/Select";
import { UpdateAfter } from "../connection";

type DefaultsListener = (
  source: SessionSource,
  project: string,
  change: Partial<WorktreeDefaults>,
) => void;
const changes = new Set<DefaultsListener>();

export function defaultsChanged(...args: Parameters<DefaultsListener>) {
  for (const notify of changes) notify(...args);
}

export function useBases(project: string | null, view: "settings" | "new-session") {
  const source = useSource();
  const connection = useConnection();
  const fromFile = useSourceState()?.projects.find((row) => row.id === project)?.repositoryDefaults
    ?.worktreeByDefault;
  const [attempt, retry] = useState(0);
  const [listed, setListed] = useState<{
    source: SessionSource;
    project: string;
    connection: typeof connection;
    attempt: number;
    result: Outcome<Bases>;
  }>();
  const editing = view === "settings" && listed?.result.ok;
  useEffect(() => {
    const changed: DefaultsListener = (from, id, change) => {
      if (source !== from || project !== id) return;
      if (!editing) {
        retry((n) => n + 1);
        return;
      }
      setListed((current) => {
        if (!current?.result.ok) return current;
        const bases = current.result.value;
        return {
          ...current,
          result: ok({
            ...bases,
            defaults: {
              ...bases.defaults,
              ...change,
              ...(change.worktreeByDefault !== undefined && {
                worktreeByDefaultSource: change.worktreeByDefaultSource ?? "personal",
              }),
            },
          }),
        };
      });
    };
    changes.add(changed);
    return () => {
      changes.delete(changed);
    };
  }, [source, project, editing]);
  useEffect(() => {
    if (!project || (connection.source === "server" && !connection.live)) return;
    let active = true;
    void source.listBases(project).then((result) => {
      if (active) setListed({ source, project, connection, attempt, result });
    });
    return () => {
      active = false;
    };
  }, [source, connection, project, attempt, fromFile]);
  const result =
    listed?.source === source &&
    listed.project === project &&
    listed.connection === connection &&
    listed.attempt === attempt
      ? listed.result
      : null;
  if (listed && !result) setListed(undefined);
  return {
    bases: result?.ok ? result.value : null,
    failure: result && !result.ok ? result.failure : null,
    reload: () => retry((n) => n + 1),
  };
}

export function needsFirstCommit(bases: Bases) {
  return (
    bases.current.commit === null &&
    !bases.local.length &&
    !bases.remote.length &&
    bases.default.kind === "current"
  );
}

export function basesFailure(failure: Failure) {
  if (failure.code === "not_a_repository")
    return "This folder does not use Git. Sessions work in the folder itself.";
  if (failure.code === "unknown_method") return "The server is too old for worktrees.";
  return failure.message;
}

export function BasesStatus({ failure, reload }: { failure: Failure | null; reload: () => void }) {
  return (
    <div role="status" className="flex items-center gap-2 text-small text-muted wrap-anywhere">
      {failure ? (
        <>
          <span tabIndex={0}>
            <PathText text={basesFailure(failure)} />
          </span>
          <UpdateAfter failure={failure} updated={reload} />
          {failure.code !== "not_a_repository" && <Button onClick={reload}>Try again</Button>}
        </>
      ) : (
        "Loading worktree bases…"
      )}
    </div>
  );
}

function baseKey(base: Base | null) {
  if (!base) return "automatic";
  if (base.kind === "current") return "current";
  return JSON.stringify(base.kind === "remote" ? [base.remote, base.branch] : [base.branch]);
}

export function BasePicker({
  bases,
  value,
  automatic = false,
  searchable = false,
  disabled,
  onChange,
}: {
  bases: Bases;
  value: Base | null;
  automatic?: boolean;
  searchable?: boolean;
  disabled?: boolean;
  onChange: (base: Base | null) => void;
}) {
  const { current, local, remote } = bases;
  const options = new Map<string, { item: SelectItem<string>; base: Base | null }>();
  function add(base: Base | null) {
    const key = baseKey(base);
    let item: SelectItem<string> = { value: key, label: "Automatic" };
    if (base?.kind === "current") {
      const label = current.branch
        ? "Current · " + current.branch
        : current.commit
          ? `No branch · ${current.commit}`
          : "Current";
      item = { value: key, label, group: "Current", disabled: current.commit === null };
    } else if (base) {
      item = {
        value: key,
        label: base.kind === "local" ? base.branch : base.remote + "/" + base.branch,
        group: base.kind === "local" ? "Local branches" : "Remote branches",
      };
    }
    item.accessibleName = plainText(item.label);
    options.set(key, { base, item });
  }
  if (automatic) add(null);
  add({ kind: "current" });
  for (const { branch } of local) add({ kind: "local", branch });
  const checkedOut =
    searchable && current.branch && current.commit
      ? ({ kind: "local", branch: current.branch } as const)
      : null;
  if (checkedOut) add(checkedOut);
  for (const { remote: name, branch } of remote)
    add({ kind: "remote", remote: name, branch, fetch: true });
  add(bases.default);
  if (value) add(value);
  const notice = bases.truncated ? (
    <p className="px-3 py-2 text-small text-muted">
      More branches not shown
      {bases.omitted > 0 ? " (" + bases.omitted + " names omitted)" : ""}
    </p>
  ) : null;
  const selected = baseKey(value);
  const choose = (key: string) => onChange(options.get(key)!.base);
  if (checkedOut) options.delete("current");
  const items = Array.from(options.values(), (entry) => entry.item);
  return (
    <div className="flex w-56 max-w-full flex-col gap-1">
      {searchable ? (
        <BranchSearch
          items={items}
          current={current.branch}
          selected={selected === "current" && checkedOut ? baseKey(checkedOut) : selected}
          disabled={disabled}
          choose={choose}
          notice={notice}
        />
      ) : (
        <Select
          aria-label={automatic ? "Default base" : "Base"}
          disabled={disabled}
          items={items}
          value={selected}
          onValueChange={choose}
          notice={notice}
        />
      )}
      {current.commit === null && (
        <span className="text-small text-muted">Current has no commit yet.</span>
      )}
    </div>
  );
}
