import { formatSize } from "../dictation";
import { useRef, useState } from "react";
import type { RollbackPreview, SetupReport } from "../desktop/desktop";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

export type Change = "install" | "update" | "rollback" | "enableLinger";
export type Choice = Change | "now" | "idle" | "anyway";
interface Props {
  action: Change;
  name: string;
  local: boolean;
  linux?: boolean;
  sshMultiplexing?: boolean;
  info: SetupReport;
  exception: boolean;
  hold?: string;
  preview?: RollbackPreview;
  review?: string;
  failure?: string;
  busy?: string;
  close: () => void;
  choose: (choice: Choice) => void;
}
const titles = {
  install: "Install the server on",
  update: "Update the server on",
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
  exception,
  hold,
  preview,
  review,
  failure,
  busy,
  close,
  choose,
}: Props) {
  const [warn, setWarn] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const warning = warn && exception;
  const change = action === "update" || action === "install";
  const updateNow = () => {
    if (exception) {
      setWarn(true);
      cancel.current?.focus();
    } else choose("now");
  };
  return (
    <Dialog
      open
      initialFocus={cancel}
      title={warning ? `Update anyway on ${name}?` : `${titles[action]} ${name}`}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <Button ref={cancel} onClick={close}>
            Cancel
          </Button>
          {warning ? (
            <Button variant="primary" onClick={() => choose("anyway")}>
              Update anyway
            </Button>
          ) : action === "update" ? (
            <>
              {!exception ? <Button onClick={() => choose("idle")}>Update when idle</Button> : null}
              <Button variant="primary" disabled={!!hold && !exception} onClick={updateNow}>
                Update now
              </Button>
            </>
          ) : action === "rollback" ? (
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
        {warning ? (
          <p>
            The server on {name} is too old for this app to see whether a session is working there.
            Without that information, Update when idle would wait forever. Updating restarts the
            server. Any turn running there will be cut short and recorded as interrupted.
          </p>
        ) : change ? (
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
            {action === "install" ? (
              <>
                <p>
                  It starts with {linux ? "Linux" : "the computer"}. A Whaleshark server that is
                  already set up there is replaced.
                </p>
                <details open={!!failure}>
                  <summary className="cursor-pointer text-muted">Details</summary>
                  <p className="mt-1">
                    The server usually goes in <code>~/.local/share/whaleshark/server</code>, and
                    its data stays in <code>~/.whaleshark</code>.
                  </p>
                </details>
              </>
            ) : (
              <p>
                Updating restarts the server.
                {exception
                  ? null
                  : " Update when idle waits until no session has worked for 60 seconds. Keep this app open while it waits."}
              </p>
            )}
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
        {hold && !exception && action !== "enableLinger" && (action !== "rollback" || preview) ? (
          <p>{hold}</p>
        ) : null}
      </div>
    </Dialog>
  );
}
