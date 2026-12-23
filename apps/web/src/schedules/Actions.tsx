import { useEffect, useState } from "react";
import type { Schedule } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { Editor, type Draft } from "./Editor";
import { TemplateGrid } from "./Templates";
import { changes, sameContent, type Definition } from "./form";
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
  const [version, reload] = useState(0);
  const [loaded, set] = useState<{ row: Row; schedule: Schedule }>();
  const [base, touch] = useState<Schedule>();
  const [form, restart] = useState(0);
  const [error, report] = useState("");
  const [failed, fail] = useState("");
  const schedule = loaded?.schedule;
  const conflict = !!base && !!schedule && !sameContent(base, schedule);
  const changed = action.kind === "delete" && action.row !== current;
  const busy = unavailable || pending.has(current?.id ?? "");
  const reading = kind === "edit" && loaded?.row !== current;
  useEffect(() => {
    if (!current || kind !== "edit" || unavailable) return;
    const controller = new AbortController();
    fail("");
    void store.get(current, controller.signal).then(
      (schedule) => {
        if (!controller.signal.aborted) set({ row: current, schedule });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          fail(error instanceof Error ? error.message : String(error));
      },
    );
    return () => controller.abort();
  }, [store, current, version, kind, unavailable]);
  function retry() {
    report("");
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
          await store.write(current, "schedules.update", {
            id: current.id,
            ...patch,
            ifUpdatedAt: schedule.updatedAt,
          });
      } else return;
      close();
    } catch (error) {
      if (kind === "edit" && error instanceof ScheduleError && error.code === "conflict") {
        retry();
        report("The automation just changed. Save again.");
      } else report(error instanceof Error ? error.message : "Could not save the automation.");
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
      ) : kind !== "new" && !current && !unavailable && !base ? (
        <p role="alert">This automation was removed.</p>
      ) : (
        <>
          {base && !current && !unavailable && (
            <p role="alert">This automation was removed. Your changes are not saved.</p>
          )}
          {!unavailable && changed && (
            <p role="alert">This automation changed in another window.</p>
          )}
          {conflict && current && (
            <div role="alert" className="flex flex-col gap-2">
              <p>
                This automation was changed since you opened it. Your changes are not saved. If you
                keep them, everything you did not touch stays as it is now.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => {
                    report("");
                    touch(schedule);
                  }}
                >
                  Keep my changes
                </Button>
                <Button
                  onClick={() => {
                    report("");
                    touch(undefined);
                    restart((n) => n + 1);
                  }}
                >
                  Take the new one
                </Button>
              </div>
            </div>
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
              key={form}
              original={schedule}
              draft={action.kind === "new" ? action.draft : undefined}
              disabled={busy || conflict || reading}
              onTouch={() => touch((before) => before ?? schedule)}
              cancel={close}
              save={(value) => void send(value)}
            />
          ) : failed ? null : (
            <p role="status">Loading automation…</p>
          )}
          {failed && current && (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              <p>
                <Revealed text={failed} controls />
              </p>
              <Button onClick={retry}>Retry</Button>
            </div>
          )}
        </>
      )}
      {error && !conflict && (
        <p role="alert">
          <Revealed text={error} controls />
        </p>
      )}
    </Dialog>
  );
}
