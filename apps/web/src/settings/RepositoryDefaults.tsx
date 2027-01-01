import { repositoryDefaultsFeature, type SavedCommand } from "@whaleshark/protocol";
import { useState } from "react";
import {
  hasFeature,
  useSource,
  useSourceState,
  type Project,
  type WorktreeDefaults,
} from "../sessions";
import { Button } from "../ui/Button";
import { Popover } from "../ui/Popover";
import { Revealed } from "../ui/Revealed";
import { defaultsChanged } from "../worktrees";

function Definition({ command }: { command: SavedCommand }) {
  return (
    <div className="flex flex-col gap-1 wrap-anywhere">
      <strong>
        <Revealed text={command.name} controls ignorables />
      </strong>
      <code className="font-code text-code whitespace-pre-wrap">
        <Revealed text={command.line} controls ignorables />
      </code>
      <span>
        {command.setup
          ? command.waitForSetup
            ? "Setup · agent waits"
            : "Setup · agent starts immediately"
          : "Manual · no waiting"}
      </span>
      {command.page && <span>{command.page}</span>}
    </div>
  );
}

export function RepositoryReview({ project, offline }: { project: Project; offline: boolean }) {
  const source = useSource();
  const computer =
    useSourceState()?.machines.find((row) => row.id === project.machine)?.name ?? project.machine;
  const [open, show] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState<string>();
  const rows = project.repositoryDefaults?.commands;
  if (!rows?.length || !hasFeature(source.getConnection(), repositoryDefaultsFeature)) return null;
  const count = rows.filter((row) => row.state === "pending" || row.state === "changed").length;
  async function review(command: SavedCommand, allow: boolean) {
    setBusy(true);
    const result = await source.reviewRepositoryCommand(project.id, command, allow);
    setBusy(false);
    fail(result.ok ? undefined : result.failure.message);
  }
  return (
    <Popover
      size="large"
      label="Review repository commands"
      open={open}
      onOpenChange={show}
      trigger={
        <Button size="small" disabled={offline}>
          Review repository commands ({count})
        </Button>
      }
    >
      <p className="text-ui font-medium">whaleshark.json · {computer}</p>
      <p className="text-small text-muted">
        Allow saves a command on this computer. Setup runs automatically in future worktrees.
        Personal names and setup take priority. Up to 20 commands can be active.
      </p>
      {failure && (
        <p role="alert" className="text-small text-error">
          {failure}
        </p>
      )}
      {rows.map(({ command, state, reason, previous }) => (
        <div
          key={JSON.stringify(command)}
          className="flex flex-col gap-2 border-t border-line pt-2 text-small"
        >
          {previous && (
            <>
              <strong>Previously approved</strong>
              <Definition command={previous} />
              <strong>Proposed</strong>
            </>
          )}
          <Definition command={command} />
          {reason && <p>{reason}</p>}
          {state === "approved" && <span>Approved from whaleshark.json</span>}
          <div className="flex gap-2">
            {state === "approved" || (state === "blocked" && previous) ? (
              <Button size="small" disabled={busy} onClick={() => void review(command, false)}>
                Revoke
              </Button>
            ) : (
              state !== "blocked" && (
                <>
                  <Button size="small" disabled={busy} onClick={() => void review(command, true)}>
                    Allow
                  </Button>
                  <Button size="small" variant="quiet" onClick={() => show(false)}>
                    Not now
                  </Button>
                </>
              )
            )}
          </div>
        </div>
      ))}
    </Popover>
  );
}

export function RepositoryError({ project }: { project: Project }) {
  const source = useSource();
  const error = project.repositoryDefaults?.error;
  return error && hasFeature(source.getConnection(), repositoryDefaultsFeature) ? (
    <p role="alert" className="px-3.5 text-small text-error">
      {error.message}
      {error.line && " Line " + error.line + "."}
    </p>
  ) : null;
}

function place(worktree?: boolean) {
  return worktree === undefined ? undefined : worktree ? "A new worktree" : "The folder";
}
function picture(path?: string) {
  return path === "" ? "Folder letter" : path;
}

export function DefaultSource({
  project,
  defaults,
}: {
  project: Project;
  defaults?: WorktreeDefaults;
}) {
  const source = useSource();
  const [open, show] = useState(false);
  const [failure, fail] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!hasFeature(source.getConnection(), repositoryDefaultsFeature)) return null;
  const file = project.repositoryDefaults;
  const personal = defaults
    ? defaults.worktreeByDefaultSource === "personal"
      ? place(defaults.worktreeByDefault)
      : undefined
    : project.folderMark
      ? "Custom mark"
      : picture(project.icon);
  const inherited = defaults ? place(file?.worktreeByDefault) : picture(file?.icon);
  const choices = [
    ["Personal", personal],
    ["whaleshark.json", inherited],
    ["Default", defaults ? "The folder" : "Automatic"],
  ];
  const used = personal !== undefined ? 0 : inherited !== undefined ? 1 : 2;
  const label = defaults ? "Work in" : "Icon";
  async function reset() {
    setBusy(true);
    const result = defaults
      ? await source.setWorktreeSettings(project.id, { worktreeByDefault: null })
      : await source.setProjectChoices(project.id, { icon: null, folderMark: null });
    setBusy(false);
    if (!result.ok) {
      fail(result.failure.message);
      return;
    }
    if (defaults)
      defaultsChanged(source, project.id, {
        worktreeByDefault: file?.worktreeByDefault ?? false,
        worktreeByDefaultSource: inherited === undefined ? "default" : "repository",
      });
    fail(undefined);
    show(false);
  }
  return (
    <Popover
      label={label + " source"}
      open={open}
      onOpenChange={show}
      trigger={
        <Button size="small" variant="quiet">
          {label} · {choices[used]![0]}
        </Button>
      }
    >
      {choices.map(([name, value], i) => (
        <p key={name} className="text-small wrap-anywhere">
          {i === used && "✓ "}
          {name} · {value ?? "Not set"}
        </p>
      ))}
      {failure && <p role="alert">{failure}</p>}
      {used === 0 && (
        <Button size="small" disabled={busy} onClick={() => void reset()}>
          Follow {inherited === undefined ? "default" : "whaleshark.json"}
        </Button>
      )}
    </Popover>
  );
}
