import {
  commandChoicesSchema,
  commandPagesFeature,
  maxCommandPageLength,
  maxFolderCommands,
  readCommandPage,
  worktreeArchiveCommandFeature,
  worktreeSetupFeature,
  worktreeSetupWaitFeature,
  type CommandChoice,
  type SavedCommand,
} from "@whaleshark/protocol";
import { RepositoryReview } from "./RepositoryDefaults";
import { useId, useState } from "react";
import { hasFeature, useSource, type Project } from "../sessions";
import { differentKeys, folderCommandId } from "../commands";
import { useBindings, readBindings, type Bindings } from "../saved-settings";
import { KeyCaps } from "../ui/KeyHint";
import { changeName, FolderShortcut, shortcutEdit, type ShortcutEdit } from "./FolderShortcut";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { Revealed } from "../ui/Revealed";

const notAPage = "The page takes a port or an address on this session’s computer.";

const shortPage = (page = "") =>
  page.replace(/^http:\/\//, "").replace(/^((?:https:\/\/)?[^/?#]+)\/$/, "$1");

interface Removal {
  before: readonly SavedCommand[];
  after: CommandChoice[];
  choices: Bindings;
  next: Bindings;
}

interface Draft extends ShortcutEdit {
  name: string;
  line: string;
  page: string;
  cleanup: boolean;
  renewCleanup?: boolean | undefined;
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
  const hasCleanup = hasFeature(source.getConnection(), worktreeArchiveCommandFeature);
  const cleaner = rows.find((row) => row.cleanup);
  const approved = rows.find((row) => row.setup);
  const hint = useId();
  const [draft, edit] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState<string | null>(null);
  const locked = busy || offline;
  const [choices, setChoices] = useBindings();
  const [removal, undo] = useState<Removal>();
  const shortcut = draft && shortcutEdit(choices, source.getState()?.projects, project, draft);
  const blocked = shortcut?.full || !!shortcut?.question;
  const choiceOf = ({
    name,
    line,
    page = null,
    cleanup = false,
    setup = false,
    waitForSetup = false,
  }: CommandChoice): CommandChoice => ({
    name,
    line,
    ...(hasPages && { page }),
    ...(hasCleanup && { cleanup }),
    ...(hasSetup && { setup }),
    ...(hasWait && { waitForSetup: setup && waitForSetup }),
  });
  function remove(row: SavedCommand) {
    const after = rows.filter((r) => r !== row);
    const next = changeName(choices, source.getState()?.projects, project, row.name);
    void save(after, next, { before: rows, after, choices, next });
  }
  async function save(commands: readonly CommandChoice[], next: Bindings, removed?: Removal) {
    if (locked) return;
    setBusy(true);
    const result = await source.setProjectChoices(project.id, {
      commands: commands.map(choiceOf),
      expectedCommands: rows.map(choiceOf),
    });
    setBusy(false);
    fail(result.ok ? null : result.failure.message);
    if (result.ok) {
      if (next !== choices) {
        if (readBindings() === choices) setChoices(next);
        else fail("The commands were saved, but shortcuts changed. Check Keyboard shortcuts.");
      }
      undo(removed);
      edit(null);
      if (!removed) onSaved?.();
    }
  }
  return (
    <section aria-label="Commands" className="flex flex-col gap-2 px-3.5 pb-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-ui font-medium">Commands</h4>
        <RepositoryReview project={project} offline={offline} />
      </div>
      {rows.map((row) => (
        <div key={row.name} className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
            <span className="flex flex-wrap items-center gap-1.5 text-ui">
              <Revealed text={row.name} />
              {differentKeys(folderCommandId(project.machine, row.name), choices).map((keys) => (
                <KeyCaps key={keys} keys={keys} />
              ))}
              {hasSetup && row.setup && (
                <span className="rounded bg-accent-soft px-1.5 text-small text-accent">Setup</span>
              )}
              {hasCleanup && row.cleanup && (
                <span className="rounded bg-accent-soft px-1.5 text-small text-accent">
                  Cleanup
                </span>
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
                cleanup: hasCleanup && !!row.cleanup,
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
            onClick={() => remove(row)}
          >
            Remove
          </Button>
        </div>
      ))}
      {removal &&
        !draft &&
        JSON.stringify(rows.map(choiceOf)) === JSON.stringify(removal.after.map(choiceOf)) &&
        JSON.stringify(choices) === JSON.stringify(removal.next) && (
          <div className="flex items-center gap-2 text-small" role="status">
            Command removed.
            <Button
              size="small"
              disabled={locked}
              onClick={() => void save(removal.before, removal.choices)}
            >
              Undo
            </Button>
          </div>
        )}
      {draft && shortcut ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (blocked) return;
            const page = readCommandPage(draft.page);
            if (hasPages && draft.page.trim() && !page) return fail(notAPage);
            const command = {
              name: draft.name.trim(),
              line: draft.line,
              page,
              cleanup: hasCleanup && draft.cleanup,
              setup: hasSetup && draft.setup,
              waitForSetup: hasWait && draft.setup && draft.waitForSetup,
            };
            const index = rows.findIndex(
              ({ name, line, page, setup, waitForSetup, cleanup }) =>
                name === draft.original?.name &&
                line === draft.original.line &&
                page === draft.original.page &&
                (!hasCleanup || !!cleanup === !!draft.original.cleanup) &&
                (!hasSetup || !!setup === !!draft.original.setup) &&
                (!hasWait || !!waitForSetup === !!draft.original.waitForSetup),
            );
            const next: CommandChoice[] = rows.map((row) => ({
              ...row,
              ...(command.setup && row.setup && { setup: false, waitForSetup: false }),
              ...(command.cleanup && row.cleanup && { cleanup: false }),
            }));
            if (!draft.original) next.push(command);
            else if (index === -1) return fail("This command changed or was removed.");
            else next[index] = command;
            if (!commandChoicesSchema.safeParse(next).success)
              return fail("Use a different name and one command line.");
            void save(next, shortcut.next);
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
          <FolderShortcut
            edit={shortcut}
            disabled={locked}
            change={({ keys, answer }) => edit({ ...draft, keys, answer })}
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
              edit({
                ...draft,
                line: e.target.value,
                cleanup: false,
                renewCleanup: draft.cleanup || draft.renewCleanup,
                setup: false,
                waitForSetup: false,
              })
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
          {(hasSetup || hasCleanup) && (
            <div className="flex w-full min-w-0 flex-col items-start gap-1.5">
              {draft.line && (
                <code className="w-full font-code text-code wrap-anywhere whitespace-pre-wrap">
                  <Revealed text={draft.line} controls ignorables />
                </code>
              )}
              {hasSetup && (
                <>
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
                </>
              )}
              {hasCleanup && (
                <>
                  <Switch
                    label="Run in the worktree when archiving"
                    className="max-w-full [&>span]:whitespace-normal"
                    checked={draft.cleanup}
                    disabled={locked || !draft.line.trim()}
                    onCheckedChange={(cleanup) => edit({ ...draft, cleanup, renewCleanup: false })}
                  />
                  <p className="text-small text-muted">
                    Runs after the session’s other commands stop, never in the main folder.
                  </p>
                  {draft.cleanup && cleaner && cleaner.name !== draft.original?.name && (
                    <p className="text-small wrap-anywhere" role="status">
                      Saving replaces <Revealed text={cleaner.name} /> as the cleanup command.
                    </p>
                  )}
                  {!draft.cleanup && draft.renewCleanup && (
                    <p className="text-small" role="status">
                      Turn on cleanup again to approve the changed command.
                    </p>
                  )}
                </>
              )}
            </div>
          )}
          <Button type="submit" disabled={locked || blocked}>
            Save
          </Button>
          <Button
            type="button"
            aria-label={shortcut.question ? "Cancel command edit" : undefined}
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
              edit({
                name: "",
                line: "",
                page: "",
                cleanup: false,
                setup: false,
                waitForSetup: false,
              })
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
