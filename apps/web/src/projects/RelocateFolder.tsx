import { projectRelocationFeature } from "@whaleshark/protocol";
import { useRef, useState, useEffect } from "react";
import { PathText, plainText } from "../git";
import { FolderDialog } from "./FolderDialog";
import { offers } from "./new-folder";
import { useSource, useConnection } from "../sessions";
import { Button } from "../ui/Button";

const title = "Choose another place";

export function RelocateFolder({
  project,
  missing,
  refresh,
  report,
  retry,
}: {
  project: string;
  missing?: boolean;
  refresh?: () => void;
  retry?: () => void;
  report?: (message: string) => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const focus = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState<{ path: string; warning: string; confirm: string }>();
  const enabled = offers(connection, projectRelocationFeature);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    if (!enabled || missing !== undefined) return;
    let live = true;
    void source.projectMissing(project).then((reply) => {
      if (live) setChecked(reply.ok && reply.value);
    });
    return () => {
      live = false;
    };
  }, [enabled, source, project, missing]);
  const again = retry && <Button onClick={retry}>Try again</Button>;
  if (!enabled) return again ?? null;
  const gone = missing ?? checked;
  async function choose(path?: string, confirm?: string) {
    setOpen(false);
    if (!path || busy) return;
    setBusy(true);
    setProblem("");
    setPending(undefined);
    const reply = await source.relocateProject(project, path, confirm);
    setBusy(false);
    if (!reply.ok) return setProblem(reply.failure.message);
    const { warning, missing } = reply.value;
    if (warning) return setPending({ path, warning, confirm: reply.value.confirm });
    if (missing.length)
      (report ?? setProblem)(
        "Worktrees not found: " + missing.map((tree) => tree.folder).join(", "),
      );
    setChecked(false);
    refresh?.();
  }
  return (
    <>
      {problem ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {plainText(problem)}
        </p>
      ) : null}
      {checked && missing === undefined ? (
        <p className="text-small text-muted">This folder is gone.</p>
      ) : null}
      {gone &&
        (pending ? (
          <div className="space-y-1 text-small">
            <p className="text-appr-badge-fg">{pending.warning}</p>
            <div className="mb-2">
              <PathText text={pending.path} />
            </div>
            <div className="flex flex-wrap gap-1">
              <Button onClick={() => setPending(undefined)}>Cancel</Button>
              <Button onClick={() => void choose(pending.path, pending.confirm)}>
                Use this folder anyway
              </Button>
            </div>
          </div>
        ) : (
          <Button ref={focus} disabled={busy} onClick={() => setOpen(true)}>
            {title}
          </Button>
        ))}
      {!pending && again}
      {open ? (
        <FolderDialog
          open
          onClose={() => setOpen(false)}
          picker={{ title, focus, useField: true, choose: (path) => void choose(path) }}
        />
      ) : null}
    </>
  );
}
