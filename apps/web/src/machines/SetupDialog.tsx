import { formatSize } from "../dictation";
import { useRef } from "react";
import type { RollbackPreview, SetupReport } from "../desktop/desktop";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

export type Change = "install" | "rollback" | "enableLinger";
interface Props {
  action: Change;
  name: string;
  local: boolean;
  linux?: boolean;
  sshMultiplexing?: boolean;
  info: SetupReport;
  hold?: string;
  preview?: RollbackPreview;
  review?: string;
  failure?: string;
  busy?: string;
  close: () => void;
  choose: (choice: Change) => void;
}
const titles = {
  install: "Install the server on",
  rollback: "Roll back the server on",
  enableLinger: "Keep the server running on",
};

export function SetupDialog({
  action,
  name,
  local,
  linux = false,
  sshMultiplexing,
  info,
  hold,
  preview,
  review,
  failure,
  busy,
  close,
  choose,
}: Props) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      initialFocus={cancel}
      title={`${titles[action]} ${name}`}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <Button ref={cancel} onClick={close}>
            Cancel
          </Button>
          {action === "rollback" ? (
            preview ? (
              <Button variant="primary" disabled={!!hold || !!busy} onClick={() => choose(action)}>
                Roll back
              </Button>
            ) : null
          ) : (
            <Button
              variant="primary"
              disabled={action === "install" && !!hold}
              onClick={() => choose(action)}
            >
              {action === "install" ? "Install the server" : "Keep it running"}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-2 text-small [overflow-wrap:anywhere]">
        {!local && sshMultiplexing === false ? (
          <p>
            Windows opens a new SSH connection for each step. {name} may ask you to sign in again.
          </p>
        ) : null}
        {action === "install" ? (
          <>
            {linux && info.adds?.length ? (
              <p>
                The Linux on this computer lacks {info.adds.join(", ")}. This installs that first,
                as the administrator of that Linux.
              </p>
            ) : null}
            <p>
              Version {info.version}{" "}
              {local
                ? "comes with this app"
                : `will download on ${name}${info.size ? ` (${formatSize(info.size)})` : ""}`}
              .
            </p>
            <p>
              It usually starts with {linux ? "Linux" : "the computer"}. A Whaleshark server that is
              already set up there is replaced.
            </p>
            <details open={!!failure}>
              <summary className="cursor-pointer text-muted">Details</summary>
              <p className="mt-1">
                The server usually goes in <code>~/.local/share/whaleshark/server</code>, and its
                data stays in <code>~/.whaleshark</code>.
              </p>
            </details>
          </>
        ) : action === "enableLinger" ? (
          <p>Keep the server running after you log out of {name}?</p>
        ) : preview ? (
          <>
            {review ? <p role="status">{review}</p> : null}
            <p>
              Roll back {name} from {preview.from} to {preview.to}? If the service is installed, the
              server will try to stop and restart it.
            </p>
            {preview.restoresBackupFrom ? (
              <p>
                Rolling back may restore the database backup taken on {preview.restoresBackupFrom}.
                Changes since then will be missing from the restored database. The server keeps the
                newer database beside it.
              </p>
            ) : null}
          </>
        ) : null}
        {busy ? <p role="status">{busy}</p> : null}
        {failure ? <p role="alert">{failure}</p> : null}
        {hold && action !== "enableLinger" && (action !== "rollback" || preview) ? (
          <p>{hold}</p>
        ) : null}
      </div>
    </Dialog>
  );
}
