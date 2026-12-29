import {
  commandChoicesSchema,
  commandPagesFeature,
  maxCommandPageLength,
  maxFolderCommands,
  readCommandPage,
  type CommandChoice,
  type SavedCommand,
} from "@whaleshark/protocol";
import { useId, useState } from "react";
import { hasFeature, useSource, type Project } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

const notAPage = "The page takes a port or an address on this session’s computer.";

const shortPage = (page = "") =>
  page.replace(/^http:\/\//, "").replace(/^((?:https:\/\/)?[^/?#]+)\/$/, "$1");

interface Draft {
  name: string;
  line: string;
  page: string;
  original?: SavedCommand;
}

export function ProjectCommands({ project, offline }: { project: Project; offline: boolean }) {
  const source = useSource();
  const rows = project.commands ?? [];
  const hasPages = hasFeature(source.getConnection(), commandPagesFeature);
  const hint = useId();
  const [draft, edit] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState<string | null>(null);
  const locked = busy || offline;
  const choiceOf = ({ name, line, page = null }: CommandChoice): CommandChoice =>
    hasPages ? { name, line, page } : { name, line };
  async function save(commands: CommandChoice[]) {
    if (locked) return;
    setBusy(true);
    const result = await source.setProjectChoices(project.id, {
      commands: commands.map(choiceOf),
      expectedCommands: rows.map(choiceOf),
    });
    setBusy(false);
    fail(result.ok ? null : result.failure.message);
    if (result.ok) edit(null);
  }
  return (
    <section aria-label="Commands" className="flex flex-col gap-2 px-3.5 pb-3">
      <h4 className="text-ui font-medium">Commands</h4>
      {rows.map((row) => (
        <div key={row.name} className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
            <span className="text-ui">{row.name}</span>
            <code className="font-code text-code text-muted">{row.line}</code>
            {hasPages && row.page && (
              <span className="text-small text-muted">{shortPage(row.page)}</span>
            )}
          </div>
          <Button
            size="small"
            aria-label={"Edit " + row.name}
            disabled={locked || !!draft}
            onClick={() => edit({ ...row, page: shortPage(row.page), original: row })}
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
            const command = { name: draft.name.trim(), line: draft.line, page };
            const next: CommandChoice[] = [...rows];
            const index = next.findIndex(
              ({ name, line, page }) =>
                name === draft.original?.name &&
                line === draft.original.line &&
                page === draft.original.page,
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
            onChange={(e) => edit({ ...draft, line: e.target.value })}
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
            onClick={() => edit({ name: "", line: "", page: "" })}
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
