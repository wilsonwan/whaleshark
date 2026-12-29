import { useRef, useState } from "react";
import { plainText } from "../git";
import { ready, useConnection, useSource, type FolderRecovery } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { RelocateFolder } from "./RelocateFolder";

const empty = "Continue in an empty folder";

export function FolderRecoveryCard({
  session,
  recovery,
}: {
  session: string;
  recovery: FolderRecovery;
}) {
  const source = useSource();
  const connected = ready(useConnection());
  const [confirm, setConfirm] = useState(false);
  const focus = useRef<HTMLButtonElement>(null);
  const state = recovery.read();
  if (state?.phase !== "missing") return null;
  const { project, path, progress, answer, key } = state;
  const busy = !!progress || !connected;
  const begin = (words: string) => connected && recovery.begin(key, words);
  const finish = (problem?: string) => recovery.finish(key, problem);
  const found = () => recovery.found(key);
  async function check() {
    if (!begin("Checking the original folder…")) return;
    const reply = await source.projectMissing(project);
    if (!reply.ok) finish("Could not check the folder. " + reply.failure.message);
    else if (reply.value) finish("The folder is still missing.");
    else found();
  }
  async function continueHere() {
    if (!begin("Creating an empty folder…")) return;
    setConfirm(false);
    const reply = await source.continueWithoutFolder(session, project);
    if (!reply.ok) finish(reply.failure.message);
    else if (recovery.read()?.key === key) recovery.recovered();
  }
  return (
    <section
      aria-label="Missing folder"
      className="flex min-w-0 flex-col gap-3 rounded-card border border-appr-border bg-appr-badge px-4 py-3 text-ui"
    >
      <div>
        <p className="font-medium text-appr-badge-fg">Whaleshark can’t find this folder</p>
        <bdi className="block font-mono text-small whitespace-pre-wrap wrap-anywhere">
          {plainText(path)}
        </bdi>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <RelocateFolder
          project={project}
          missing
          recovery={{ busy, begin, finish }}
          refresh={found}
          report={(problem) => recovery.report(key, problem)}
        />
        <Button ref={focus} disabled={busy} onClick={() => setConfirm(true)}>
          {empty}
        </Button>
        <Button disabled={busy} onClick={() => void check()}>
          Check again
        </Button>
      </div>
      <p role="status" aria-live="polite" className="text-small wrap-anywhere empty:hidden">
        {plainText(progress || answer || (!connected ? "Reconnect to check the folder." : ""))}
      </p>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        finalFocus={focus}
        title={empty + "?"}
        showClose={false}
        footer={
          <>
            <DialogClose>
              <Button>Cancel</Button>
            </DialogClose>
            <Button variant="primary" disabled={busy} onClick={() => void continueHere()}>
              Continue
            </Button>
          </>
        }
      >
        Only this session will use a new empty folder. The conversation stays here. No files will
        move.
      </Dialog>
    </section>
  );
}
