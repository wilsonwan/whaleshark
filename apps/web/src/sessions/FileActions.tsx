import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { localMachine, startupDesktop } from "../desktop";
import { Button } from "../ui/Button";
import { DialogFrame, DialogTitle } from "../ui/Dialog";
import { MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { useActionMenu } from "../ui/use-action-menu";
import { useConnection, useSource } from "./data";
import { computer, transfer, type Operation, type TransferFile } from "./file-transfer";
import { SessionFolder } from "./folder";

const failures: Record<string, string> = {
  same: "Choose a different place or name to keep the original file.",
  changed: "The file changed. Try again with the new version.",
  missing: "The file is no longer available.",
  lost: "The connection was lost.",
  read: "Could not read the file.",
  write: "Could not write the destination.",
  clipboard: "Could not put the file on the clipboard.",
  editor: "Could not open the file in that editor.",
};

type Job = {
  action: Operation;
  state: "ask" | "working" | "failed" | "done";
  done: number;
  total?: number;
  failure?: string;
  machine: string;
  label: string;
};

export function useFileActions(file: TransferFile | undefined, openInFiles?: () => void) {
  const server = useSource();
  const owner = computer(useConnection());
  const folder = useContext(SessionFolder);
  const popup = useActionMenu();
  const [job, setJob] = useState<Job>();
  const [copied, setCopied] = useState<string>();
  const [verified, setVerified] = useState<string>();
  const running = useRef<AbortController | undefined>(undefined);
  const path = file && "path" in file.source ? file.source.path : undefined;
  const windows = folder && /^[a-z]:[\\/]/i.test(folder);
  const full =
    path && folder && (windows || folder.startsWith("/"))
      ? folder.replace(windows ? /[\\/]+$/ : /\/+$/, "") +
        (windows ? "\\" + path.replaceAll("/", "\\") : "/" + path)
      : undefined;
  const session = file && "session" in file.source ? file.source.session : undefined;
  const version = file?.version;
  const key = JSON.stringify([session, path, version, owner?.machine, owner?.connection]);
  const native = !!startupDesktop.fileAction;
  const local = owner?.machine === localMachine;
  const available = popup.opened && native && local && path ? key : undefined;
  useEffect(() => {
    if (!available || !path || !session) return;
    const controller = new AbortController();
    const info = { source: { session, path }, name: path.split("/").at(-1)!, version };
    const here = computer(server.getConnection());
    if (here)
      void transfer(server, here, info, "available", controller.signal, () => {})
        .then((result) => {
          if (!controller.signal.aborted && result === "done") setVerified(available);
        })
        .catch(() => undefined);
    return () => {
      controller.abort();
      setVerified(undefined);
    };
  }, [available, server, session, path, version]);
  const identity = JSON.stringify(file?.source);
  useEffect(() => {
    setJob(undefined);
    return () => {
      running.current?.abort();
      running.current = undefined;
    };
  }, [server, identity]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("Copied " + file?.name);
    } catch {
      setCopied("Could not copy to the clipboard.");
    }
  }

  function stop() {
    running.current?.abort();
    running.current = undefined;
    setJob(undefined);
  }

  function start(action: Operation, confirmed = false) {
    if (!file || !owner || running.current || (job && job.machine !== owner.machine)) return;
    const next: Job = {
      state: "working",
      action,
      done: 0,
      machine: owner.machine,
      label: owner.label,
    };
    if (!local && !confirmed) {
      setJob({ ...next, state: "ask" });
      return;
    }
    const controller = new AbortController();
    running.current = controller;
    setJob(next);
    void transfer(
      server,
      owner,
      job?.state === "failed" && job.failure === "changed" ? { ...file, version: undefined } : file,
      action,
      controller.signal,
      (done, total) => {
        if (!controller.signal.aborted) setJob({ ...next, done, total });
      },
    )
      .catch(() => "lost")
      .then((result) => {
        if (controller.signal.aborted) return;
        running.current = undefined;
        if (
          result === "stopped" ||
          (result === "done" && (action === "editor" || action === "reveal"))
        )
          setJob(undefined);
        else if (result === "done") setJob({ ...next, state: "done" });
        else setJob({ ...next, state: "failed", failure: result });
      });
  }

  const events: Partial<typeof popup.events> = file ? popup.events : {};
  const controls = file && (
    <>
      {popup.menu(
        <>
          {verified === key && (
            <>
              <MenuItem onClick={() => start("editor")}>Open in editor</MenuItem>
              <MenuItem onClick={() => start("reveal")}>Show in folder</MenuItem>
            </>
          )}
          {openInFiles && <MenuItem onClick={openInFiles}>Open in Files</MenuItem>}
          {owner && <MenuItem onClick={() => start("save")}>Save as…</MenuItem>}
          {owner && native && <MenuItem onClick={() => start("copy")}>Copy file</MenuItem>}
          {path ? (
            <MenuItem onClick={() => void copy(path)}>Copy path</MenuItem>
          ) : (
            <MenuItem onClick={() => void copy(file.name)}>Copy filename</MenuItem>
          )}
          {full && <MenuItem onClick={() => void copy(full)}>Copy full path</MenuItem>}
        </>,
      )}
      {copied && (
        <span role="status" className="sr-only">
          {copied}
        </span>
      )}
      {job && (
        <DialogFrame
          open
          onOpenChange={(open) => {
            if (!open) stop();
          }}
          className="top-1/2 left-1/2 w-96 max-w-[95vw] -translate-x-1/2 -translate-y-1/2 gap-3 p-4 text-ui"
        >
          <DialogTitle className="text-title wrap-anywhere">
            <Revealed text={file.name} />
          </DialogTitle>
          {job.state === "done" ? (
            <p role="status">
              {job.action === "copy" ? "Copied " : native ? "Saved " : "Download started for "}
              <Revealed text={file.name} />
            </p>
          ) : (
            <>
              {job.machine !== localMachine && (
                <p>
                  From <Revealed text={job.label} />. Edits to this copy stay on this computer.
                </p>
              )}
              {job.state === "working" && (
                <>
                  <progress
                    className="w-full"
                    max={job.total || 1}
                    value={job.total === undefined ? undefined : job.done}
                  />
                  <p role="status">
                    {job.done.toLocaleString()} of {job.total?.toLocaleString() ?? "…"} bytes
                  </p>
                </>
              )}
              {job.state === "failed" && (
                <p role="alert">{failures[job.failure ?? "read"] ?? failures.read}</p>
              )}
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={stop}>
              {job.state === "working" ? "Stop" : job.state === "ask" ? "Cancel" : "Close"}
            </Button>
            {(job.state === "ask" || job.state === "failed") && (
              <Button
                variant="primary"
                disabled={!owner || owner.machine !== job.machine}
                onClick={() => start(job.action, true)}
              >
                {job.state === "failed"
                  ? "Retry"
                  : job.action === "save"
                    ? "Save as…"
                    : "Copy file"}
              </Button>
            )}
          </div>
        </DialogFrame>
      )}
    </>
  );
  return {
    events,
    controls,
    button: file && popup.button(),
    save: owner && file ? () => start("save") : undefined,
  };
}

export function SentAttachment({
  id,
  name,
  children,
}: {
  id: string;
  name: string;
  children: ReactNode;
}) {
  const actions = useFileActions({ source: { attachment: id }, name });
  return (
    <span className="inline-flex max-w-full min-w-0 items-center" {...actions.events}>
      {children}
      {actions.button}
      {actions.controls}
    </span>
  );
}
