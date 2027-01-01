import { gitInitFeature } from "@whaleshark/protocol";
import { DefaultSource } from "./RepositoryDefaults";
import { useState } from "react";
import { StartGit, firstCommit, insideRepository } from "../git";
import { PathText } from "../git/PathText";
import {
  hasFeature,
  useConnection,
  useSource,
  useSourceState,
  type Bases,
  type WorktreeDefaults,
} from "../sessions";
import { maxCopyIgnoredEntries } from "../sessions/worktree-actions";
import { Button } from "../ui/Button";
import { WorktreeInput } from "../worktrees/WorktreeInput";
import { Switch } from "../ui/Switch";
import {
  BasePicker,
  BasesStatus,
  defaultsChanged,
  needsFirstCommit,
  useBases,
} from "../worktrees/Bases";

export function ProjectWorktrees({ project }: { project: string }) {
  const offersInit = hasFeature(useConnection(), gitInitFeature);
  const { bases, failure, reload } = useBases(project, "settings");
  return (
    <div className="px-3.5 pb-3 text-small">
      {bases?.insideRepository && <p className="text-muted">{insideRepository}</p>}
      {bases ? (
        <WorktreeFields project={project} bases={bases} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <BasesStatus failure={failure} reload={reload} />
          {offersInit && failure?.code === "not_a_repository" && (
            <StartGit target={{ project }} reload={reload} />
          )}
        </div>
      )}
    </div>
  );
}

function WorktreeFields({ project, bases }: { project: string; bases: Bases }) {
  const source = useSource();
  const folder = useSourceState()?.projects.find((row) => row.id === project);
  const saved = bases.defaults;
  const [draft, setEntries] = useState<string[]>();
  const entries = draft ?? saved.copyIgnored;
  const [pending, setPending] = useState<Partial<Record<keyof WorktreeDefaults, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<keyof WorktreeDefaults, string>>>({});
  const [invalid, setInvalid] = useState<number>();
  async function save<K extends keyof WorktreeDefaults>(field: K, value: WorktreeDefaults[K]) {
    setPending((current) => ({ ...current, [field]: true }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    const change = { [field]: value };
    const connection = source.getConnection();
    const result = await source.setWorktreeSettings(project, change);
    if (connection !== source.getConnection()) return;
    setPending((current) => ({ ...current, [field]: false }));
    if (!result.ok) {
      if (field === "copyIgnored") setEntries(entries);
      setErrors((current) => ({ ...current, [field]: result.failure.message }));
      return;
    }
    if (field === "copyIgnored" && !entries.includes("")) setEntries(undefined);
    defaultsChanged(source, project, change);
  }
  function saveEntries(next: string[], index: number) {
    setInvalid(index);
    const complete = next.filter((entry) => entry !== "");
    if (
      complete.length === saved.copyIgnored.length &&
      complete.every((entry, i) => entry === saved.copyIgnored[i])
    ) {
      setErrors((current) => ({ ...current, copyIgnored: undefined }));
      return;
    }
    void save("copyIgnored", complete);
  }
  const error = (field: keyof WorktreeDefaults) =>
    errors[field] && (
      <p role="alert" className="text-error wrap-anywhere">
        <PathText text={errors[field]} />
      </p>
    );
  return (
    <div role="group" aria-label="Worktrees" className="mt-3 flex flex-col items-start gap-2">
      <fieldset className="flex w-full min-w-0 flex-col gap-2">
        <legend>Files that Git ignores to copy into new worktrees</legend>
        <p className="text-muted">Such as .env or config/*.local. Links are not followed.</p>
        {entries.map((entry, index) => (
          <div key={index} className="flex items-center gap-2">
            <WorktreeInput
              aria-label={"Ignored path " + (index + 1)}
              value={entry}
              readOnly={pending.copyIgnored}
              aria-invalid={!!errors.copyIgnored && index === invalid}
              onChange={(e) => {
                const text = e.currentTarget.value;
                setEntries(entries.map((old, i) => (i === index ? text : old)));
                setErrors((current) => ({ ...current, copyIgnored: undefined }));
              }}
              onBlur={() => saveEntries(entries, index)}
            />
            <Button
              aria-label={"Remove ignored path " + (index + 1)}
              disabled={pending.copyIgnored}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const next = entries.filter((_, i) => i !== index);
                setEntries(next);
                saveEntries(next, index);
              }}
            >
              Remove
            </Button>
          </div>
        ))}
        {error("copyIgnored")}
        <Button
          className="self-start"
          disabled={
            pending.copyIgnored || entries.length >= maxCopyIgnoredEntries || entries.includes("")
          }
          onClick={() => setEntries([...entries, ""])}
        >
          Add
        </Button>
      </fieldset>
      {needsFirstCommit(bases) ? (
        <p className="text-muted">{firstCommit}</p>
      ) : (
        <>
          <Switch
            label="Start new sessions in a worktree"
            checked={saved.worktreeByDefault}
            disabled={pending.worktreeByDefault}
            onCheckedChange={(checked) => void save("worktreeByDefault", checked)}
          />
          {folder && <DefaultSource project={folder} defaults={saved} />}
          {error("worktreeByDefault")}
          <span>Start from</span>
          <BasePicker
            automatic
            bases={bases}
            value={saved.defaultBase}
            disabled={pending.defaultBase}
            onChange={(base) => void save("defaultBase", base)}
          />
          {error("defaultBase")}
          <p className="text-muted">
            Automatic is the main branch of the remote, or the current branch when there is none.
          </p>
        </>
      )}
    </div>
  );
}
