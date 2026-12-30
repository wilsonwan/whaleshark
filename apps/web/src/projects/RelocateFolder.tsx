import { projectRelocationFeature } from "@whaleshark/protocol";
import { useRef, useState, useEffect } from "react";
import { PathText, plainText } from "../git";
import { FolderDialog } from "./FolderDialog";
import { offers } from "./new-folder";
import { useSource, useConnection } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";

const title = "Choose another place";
const scope = "This changes the folder for every session that uses it.";

interface Recovery {
  busy: boolean;
  begin: (progress: string) => boolean;
  finish: (problem?: string) => void;
}

export function RelocateFolder({
  project,
  missing,
  refresh,
  report,
  retry,
  recovery,
}: {
  recovery?: Recovery;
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
  const enabled = !!recovery || offers(connection, projectRelocationFeature);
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
    if (!path || busy || (recovery && !recovery.begin("Checking the new folder…"))) return;
    setBusy(true);
    setProblem("");
    setPending(undefined);
    const reply = await source.relocateProject(project, path, confirm);
    setBusy(false);
    recovery?.finish(reply.ok ? undefined : reply.failure.message);
    if (!reply.ok) {
      if (!recovery) setProblem(reply.failure.message);
      return;
    }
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
        (pending && !recovery ? (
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
          <Button
            ref={focus}
            variant={recovery ? "primary" : "default"}
            disabled={busy || recovery?.busy}
            onClick={() => setOpen(true)}
          >
            {title}
          </Button>
        ))}
      {recovery && pending && (
        <Dialog
          open
          title="Use a different folder?"
          finalFocus={focus}
          onOpenChange={(next) => {
            if (!next) setPending(undefined);
          }}
          footer={
            <>
              <DialogClose>
                <Button>Cancel</Button>
              </DialogClose>
              <Button variant="primary" onClick={() => void choose(pending.path, pending.confirm)}>
                Use this folder anyway
              </Button>
            </>
          }
        >
          <p>{pending.warning}</p>
          <PathText text={pending.path} />
          <p>{scope}</p>
        </Dialog>
      )}
      {!pending && again}
      {open ? (
        <FolderDialog
          open
          onClose={() => setOpen(false)}
          picker={{
            title,
            focus,
            useField: true,
            ...(recovery && { acceptPath: true, description: scope }),
            choose: (path) => void choose(path),
          }}
        />
      ) : null}
    </>
  );
}
