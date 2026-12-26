import { useEffect, useState } from "react";
import type { Schedule } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { Editor, type Draft } from "./Editor";
import { changes, sameContent, type Definition } from "./form";
import { ScheduleError, type Row, type Schedules } from "./source";
import {
  draftKey,
  forgetUnfinishedAutomation,
  keepUnfinishedAutomation,
  unfinishedAutomation,
} from "./unfinished";
export type Action =
  | { kind: "new"; draft?: Draft }
  | { kind: "edit" | "delete"; row: Row; name: string };
const creating = new WeakMap<Schedules, Extract<Action, { kind: "new" }>>();
const titles = {
  new: "New automation",
  edit: "Edit automation",
  delete: "Delete automation",
};

export function Actions({
  store,
  action,
  unavailable,
  close,
  created,
  deleted,
  focus,
}: {
  store: Schedules;
  action: Action;
  unavailable: boolean;
  close: () => void;
  created: (id: string) => void;
  deleted: (id: string) => void;
  focus: () => HTMLElement | null;
}) {
  const { kind } = action;
  const draft = action.kind === "new" ? action.draft : undefined;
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
  const writing = pending.has("row" in action ? action.row.id : "");
  const busy = unavailable || writing;
  const saving =
    writing && (kind !== "new" || draftKey(creating.get(store)?.draft) === draftKey(draft));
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
      if (kind === "new" && value) {
        creating.set(store, action);
        const { schedule } = await store.write(undefined, "schedules.create", value);
        forgetUnfinishedAutomation(store, draft);
        created(schedule.id);
      } else if (!current) return;
      else if (kind === "delete" && !changed) {
        await store.write(current, "schedules.delete", { id: current.id });
        deleted(current.id);
      } else if (kind === "edit" && schedule && value) {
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
    } finally {
      if (creating.get(store) === action) creating.delete(store);
    }
  }
  return (
    <Dialog
      open
      title={titles[kind]}
      size="large"
      finalFocus={focus}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {unavailable && <p role="status">Automations are unavailable. Saving is disabled.</p>}
      {kind !== "new" && !current && !unavailable && !base ? (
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
              draft={draft}
              written={kind === "new" ? unfinishedAutomation(store, draft) : undefined}
              disabled={busy || conflict || reading}
              saving={saving}
              onTouch={(values) => {
                if (kind === "new") keepUnfinishedAutomation(store, draft, values);
                else touch((before) => before ?? schedule);
              }}
              cancel={() => {
                if (kind === "new") forgetUnfinishedAutomation(store, draft);
                close();
              }}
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
