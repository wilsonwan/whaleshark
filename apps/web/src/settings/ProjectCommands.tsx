import {
  commandChoicesSchema,
  commandPagesFeature,
  maxCommandPageLength,
  maxFolderCommands,
  readCommandPage,
  worktreeSetupFeature,
  worktreeSetupWaitFeature,
  type CommandChoice,
  type SavedCommand,
} from "@whaleshark/protocol";
import { useId, useState } from "react";
import { hasFeature, useSource, type Project } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { Revealed } from "../ui/Revealed";

const notAPage = "The page takes a port or an address on this session’s computer.";

const shortPage = (page = "") =>
  page.replace(/^http:\/\//, "").replace(/^((?:https:\/\/)?[^/?#]+)\/$/, "$1");

interface Draft {
  name: string;
  line: string;
  page: string;
  setup: boolean;
  waitForSetup: boolean;
  original?: SavedCommand;
}

export function ProjectCommands({
  project,
  offline,
  onSaved,
}: {
  project: Project;
  offline: boolean;
  onSaved?: () => void;
}) {
  const source = useSource();
  const rows = project.commands ?? [];
  const hasPages = hasFeature(source.getConnection(), commandPagesFeature);
  const hasSetup = hasFeature(source.getConnection(), worktreeSetupFeature);
  const hasWait = hasSetup && hasFeature(source.getConnection(), worktreeSetupWaitFeature);
  const approved = rows.find((row) => row.setup);
  const hint = useId();
  const [draft, edit] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState<string | null>(null);
  const locked = busy || offline;
  const choiceOf = ({
    name,
    line,
    page = null,
    setup = false,
    waitForSetup = false,
  }: CommandChoice): CommandChoice => ({
    name,
    line,
    ...(hasPages && { page }),
    ...(hasSetup && { setup }),
    ...(hasWait && { waitForSetup: setup && waitForSetup }),
  });
  async function save(commands: CommandChoice[]) {
    if (locked) return;
    setBusy(true);
    const result = await source.setProjectChoices(project.id, {
      commands: commands.map(choiceOf),
      expectedCommands: rows.map(choiceOf),
    });
    setBusy(false);
    fail(result.ok ? null : result.failure.message);
    if (result.ok) {
      edit(null);
      onSaved?.();
    }
  }
  return (
    <section aria-label="Commands" className="flex flex-col gap-2 px-3.5 pb-3">
      <h4 className="text-ui font-medium">Commands</h4>
      {rows.map((row) => (
        <div key={row.name} className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
            <span className="flex flex-wrap items-center gap-1.5 text-ui">
              <Revealed text={row.name} />
              {hasSetup && row.setup && (
                <span className="rounded bg-accent-soft px-1.5 text-small text-accent">Setup</span>
              )}
            </span>
            <code className="font-code text-code whitespace-pre-wrap text-muted">
              <Revealed text={row.line} controls ignorables />
            </code>
            {hasPages && row.page && (
              <span className="text-small text-muted">{shortPage(row.page)}</span>
            )}
          </div>
          <Button
            size="small"
            aria-label={"Edit " + row.name}
            disabled={locked || !!draft}
            onClick={() =>
              edit({
                ...row,
                page: shortPage(row.page),
                setup: hasSetup && !!row.setup,
                waitForSetup: hasWait && !!row.waitForSetup,
                original: row,
              })
            }
          >
            Edit
          </Button>
          <Button
            size="small"
            variant="quiet"
            aria-label={"Remove " + row.name}
            disabled={locked || !!draft}
            onClick={() => void save(rows.filter((r) => r !== row))}
          >
            Remove
          </Button>
        </div>
      ))}
      {draft ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const page = readCommandPage(draft.page);
            if (hasPages && draft.page.trim() && !page) return fail(notAPage);
            const command = {
              name: draft.name.trim(),
              line: draft.line,
              page,
              setup: hasSetup && draft.setup,
              waitForSetup: hasWait && draft.setup && draft.waitForSetup,
            };
            const index = rows.findIndex(
              ({ name, line, page, setup, waitForSetup }) =>
                name === draft.original?.name &&
                line === draft.original.line &&
                page === draft.original.page &&
                (!hasSetup || !!setup === !!draft.original.setup) &&
                (!hasWait || !!waitForSetup === !!draft.original.waitForSetup),
            );
            const next: CommandChoice[] = rows.map((row) =>
              command.setup && row.setup ? { ...row, setup: false, waitForSetup: false } : row,
            );
            if (!draft.original) next.push(command);
            else if (index === -1) return fail("This command changed or was removed.");
            else next[index] = command;
            if (!commandChoicesSchema.safeParse(next).success)
              return fail("Use a different name and one command line.");
            void save(next);
          }}
        >
          <Input
            aria-label="Name"
            placeholder="Name"
            required
            maxLength={32}
            disabled={locked}
            className="w-32"
            value={draft.name}
            onChange={(e) => edit({ ...draft, name: e.target.value })}
          />
          <Input
            aria-label="Command"
            placeholder="Command"
            required
            maxLength={1024}
            disabled={locked}
            className="min-w-40 flex-1"
            mono
            value={draft.line}
            onChange={(e) =>
              edit({ ...draft, line: e.target.value, setup: false, waitForSetup: false })
            }
          />
          {hasPages && (
            <div className="flex w-full flex-col gap-1">
              <Input
                aria-label="Page"
                aria-describedby={hint}
                aria-invalid={failure === notAPage}
                placeholder="Page (optional)"
                maxLength={maxCommandPageLength}
                disabled={locked}
                className="aria-invalid:ring-1 aria-invalid:ring-error aria-invalid:ring-inset"
                mono
                value={draft.page}
                onChange={(e) => {
                  edit({ ...draft, page: e.target.value });
                  if (failure === notAPage) fail(null);
                }}
              />
              <p id={hint} className="text-small text-muted">
                Opens beside the session when the command’s server answers, for example 5173 or
                localhost:5173/admin.
              </p>
            </div>
          )}
          {hasSetup && (
            <div className="flex w-full min-w-0 flex-col items-start gap-1.5">
              {draft.line && (
                <code className="w-full font-code text-code wrap-anywhere whitespace-pre-wrap">
                  <Revealed text={draft.line} controls ignorables />
                </code>
              )}
              <Switch
                label="Run when creating a worktree"
                checked={draft.setup}
                disabled={locked || !draft.line.trim()}
                onCheckedChange={(setup) => edit({ ...draft, setup, waitForSetup: false })}
              />
              {hasWait && (
                <Switch
                  label="Wait for setup before starting the agent"
                  className="max-w-full [&>span]:whitespace-normal"
                  checked={draft.waitForSetup}
                  disabled={locked || !draft.setup}
                  onCheckedChange={(waitForSetup) => edit({ ...draft, waitForSetup })}
                />
              )}
              <p className="text-small text-muted">
                {!draft.setup
                  ? "Turn on automatic setup to run this command in each new worktree on this computer."
                  : hasWait && draft.waitForSetup
                    ? "The agent waits until the command succeeds in the new worktree."
                    : "The agent starts alongside the automatic command in each new worktree."}
              </p>
              {draft.setup && approved && approved.name !== draft.original?.name && (
                <p className="text-small wrap-anywhere" role="status">
                  Saving will stop <Revealed text={approved.name} /> from running automatically.
                </p>
              )}
              {!draft.setup && draft.original?.setup && draft.original.line !== draft.line && (
                <p className="text-small" role="status">
                  Turn on automatic setup again to approve the changed command.
                </p>
              )}
            </div>
          )}
          <Button type="submit" disabled={locked}>
            Save
          </Button>
          <Button
            type="button"
            variant="quiet"
            disabled={busy}
            onClick={() => {
              edit(null);
              fail(null);
            }}
          >
            Cancel
          </Button>
        </form>
      ) : (
        rows.length < maxFolderCommands && (
          <Button
            className="self-start"
            disabled={locked}
            onClick={() =>
              edit({ name: "", line: "", page: "", setup: false, waitForSetup: false })
            }
          >
            Add command
          </Button>
        )
      )}
      {failure && (
        <p role="alert" className="text-small text-error">
          {failure}
        </p>
      )}
    </section>
  );
}
