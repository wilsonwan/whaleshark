import { useEffect, useState } from "react";
import type { Schedule } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { Editor, type Draft } from "./Editor";
import { TemplateGrid } from "./Templates";
import { changes, type Definition } from "./form";
import { ScheduleError, type Row, type Schedules } from "./source";
export type Action =
  | { kind: "new"; draft?: Draft }
  | { kind: "templates" }
  | { kind: "edit" | "delete"; row: Row; name: string };
const titles = {
  new: "New automation",
  templates: "Start from a template",
  edit: "Edit automation",
  delete: "Delete automation",
};

export function Actions({
  store,
  action,
  unavailable,
  close,
  start,
  focus,
}: {
  store: Schedules;
  action: Action;
  unavailable: boolean;
  close: () => void;
  start: (draft: Draft) => void;
  focus: () => HTMLElement | null;
}) {
  const { kind } = action;
  const { rows, pending } = store.snapshot();
  const current = "row" in action ? rows.get(action.row.id) : undefined;
  const [row, setRow] = useState("row" in action ? action.row : undefined);
  const [version, reload] = useState(0);
  const [loaded, set] = useState<{ row: Row; schedule: Schedule; version: number }>();
  const [error, report] = useState("");
  const [failed, fail] = useState(false);
  const schedule =
    loaded?.row === row && loaded?.version === version ? loaded?.schedule : undefined;
  const changed = row !== current;
  const busy = unavailable || pending.has(current?.id ?? "");
  useEffect(() => {
    if (!row || kind === "delete" || kind === "templates") return;
    const controller = new AbortController();
    fail(false);
    void store.get(row, controller.signal).then(
      (schedule) => {
        if (!controller.signal.aborted) set({ row, schedule, version });
      },
      (error: unknown) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        if (!controller.signal.aborted) {
          report(failure.message);
          fail(true);
        }
      },
    );
    return () => controller.abort();
  }, [store, row, version, kind]);
  function refresh() {
    report("");
    setRow(current);
    reload((v) => v + 1);
  }
  async function send(value?: Definition) {
    if (busy) return;
    report("");
    try {
      if (kind === "new" && value) await store.write(undefined, "schedules.create", value);
      else if (!current) return;
      else if (kind === "delete" && !changed)
        await store.write(current, "schedules.delete", { id: current.id });
      else if (kind === "edit" && schedule && value) {
        const patch = changes(value, schedule);
        if (Object.keys(patch).length)
          await store.write(current, "schedules.update", { id: current.id, ...patch });
      } else return;
      close();
    } catch (error) {
      if (error instanceof ScheduleError && error.code === "conflict") refresh();
      report(error instanceof Error ? error.message : "Could not save the automation.");
    }
  }
  return (
    <Dialog
      open
      title={titles[kind]}
      size={kind === "delete" ? "large" : "wide"}
      finalFocus={focus}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {unavailable && <p role="status">Automations are unavailable. Saving is disabled.</p>}
      {kind === "templates" ? (
        <TemplateGrid choose={start} />
      ) : kind !== "new" && !current && !unavailable ? (
        <p role="alert">This automation was removed.</p>
      ) : (
        <>
          {!unavailable && changed && (
            <p role="alert">
              This automation changed in another window.{" "}
              {kind === "edit" && (
                <>
                  Saving overwrites the fields you changed.{" "}
                  <Button onClick={refresh}>Reload</Button>
                </>
              )}
            </p>
          )}
          {kind === "delete" ? (
            <>
              <p>
                Delete <Revealed text={action.name} controls /> and its run history?
              </p>
              <Button disabled={busy || changed} onClick={() => void send()}>
                Delete
              </Button>
            </>
          ) : kind === "new" || (kind === "edit" && schedule) ? (
            <Editor
              key={version}
              original={schedule}
              draft={action.kind === "new" ? action.draft : undefined}
              disabled={busy}
              cancel={close}
              save={(value) => void send(value)}
            />
          ) : failed ? (
            <Button onClick={refresh}>Retry</Button>
          ) : (
            <p role="status">Loading automation…</p>
          )}
        </>
      )}
      {error && (
        <p role="alert">
          <Revealed text={error} controls />
        </p>
      )}
    </Dialog>
  );
}
