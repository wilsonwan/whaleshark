import { useState } from "react";
import { PathText } from "../git/PathText";
import { useSource, type Bases, type WorktreeDefaults } from "../sessions/data";
import { maxCopyIgnoredEntries } from "../sessions/worktree-actions";
import { Button } from "../ui/Button";
import { WorktreeInput } from "../worktrees/WorktreeInput";
import { Switch } from "../ui/Switch";
import { BasePicker, BasesStatus, defaultsChanged, useBases } from "../worktrees/Bases";

export function ProjectWorktrees({ project, nameId }: { project: string; nameId: string }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="px-3.5 pb-3 text-small">
      <Button aria-expanded={open} aria-describedby={nameId} onClick={() => setOpen(!open)}>
        Worktrees
      </Button>
      {open && <OpenedGroup project={project} />}
    </div>
  );
}

function OpenedGroup({ project }: { project: string }) {
  const { bases, failure, reload } = useBases(project, "settings");
  return bases ? (
    <WorktreeFields project={project} bases={bases} />
  ) : (
    <BasesStatus failure={failure} reload={reload} />
  );
}

function WorktreeFields({ project, bases }: { project: string; bases: Bases }) {
  const source = useSource();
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
        <legend>Ignored files copied into new worktrees</legend>
        <p className="text-muted">
          Paths are relative to the project. * and ? match within one part. Only ignored files are
          copied. Links are never followed.
        </p>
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
      <Switch
        label="Start new sessions in a worktree"
        checked={saved.worktreeByDefault}
        disabled={pending.worktreeByDefault}
        onCheckedChange={(checked) => void save("worktreeByDefault", checked)}
      />
      {error("worktreeByDefault")}
      <span>Default base</span>
      <BasePicker
        automatic
        bases={bases}
        value={saved.defaultBase}
        disabled={pending.defaultBase}
        onChange={(base) => void save("defaultBase", base)}
      />
      {error("defaultBase")}
      <p className="text-muted">
        Automatic uses the locally recorded default branch of origin or the only remote, falling
        back to Current.
      </p>
    </div>
  );
}
