import { folderCommandsSchema, maxFolderCommands, type FolderCommand } from "@whaleshark/protocol";
import { useState } from "react";
import { useSource, type Project } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

export function ProjectCommands({ project, offline }: { project: Project; offline: boolean }) {
  const source = useSource();
  const rows = project.commands ?? [];
  const [draft, edit] = useState<(FolderCommand & { original?: FolderCommand }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, fail] = useState<string | null>(null);
  const locked = busy || offline;
  async function save(commands: FolderCommand[]) {
    if (locked) return;
    setBusy(true);
    const result = await source.setProjectChoices(project.id, { commands, expectedCommands: rows });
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
          </div>
          <Button
            size="small"
            aria-label={"Edit " + row.name}
            disabled={locked || !!draft}
            onClick={() => edit({ ...row, original: row })}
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
            const command = { name: draft.name.trim(), line: draft.line };
            const next = [...rows];
            const index = next.findIndex(
              (row) => row.name === draft.original?.name && row.line === draft.original.line,
            );
            if (!draft.original) next.push(command);
            else if (index === -1) return fail("This command changed or was removed.");
            else next[index] = command;
            if (!folderCommandsSchema.safeParse(next).success)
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
            onClick={() => edit({ name: "", line: "" })}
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
