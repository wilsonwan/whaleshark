import { Fragment } from "react";
import { useSetupRows, useUpdateControl } from "../connection/ServerSetup";
import { Check, Plus, Settings2 } from "lucide-react";
import { directorySummary, machineSummary, type Summary } from "../connection/status";
import { useConnection, useSourceState } from "../sessions/data";
import { openSettings } from "../shell/overlays";
import { cx } from "../ui/classes";
import { AnchoredMenu, MenuItem, MenuSeparator } from "../ui/Menu";
import { ConnectionIcon } from "./ConnectionIcon";
import { useMachines, useMachinesStore } from "./context";
import type { MachineSummary } from "./interface";
import { setPickerOpen, usePickerOpen } from "./picker";
import { requestAddConnection } from "./request";
import { StateDot } from "./StateDot";

function pickerSummary(machine: MachineSummary): Summary {
  return machine.active && machine.state.state === "needs-person"
    ? { text: "Needs you", tone: "failed" }
    : machineSummary(machine);
}

export function MachinePicker({ anchor }: { anchor: HTMLElement | null }) {
  const rows = useSetupRows();
  const control = useUpdateControl();
  const store = useMachinesStore();
  const { machines } = useMachines();
  const status = useConnection();
  const open = usePickerOpen();
  const state = useSourceState();
  if (!open || !store || status.source !== "server") return null;
  const merged = state?.filter !== undefined;
  const chosenId = merged ? state.filter : status.state.machine;
  const summaryFor = (row: MachineSummary) => {
    const machine = state?.machines.find((m) => m.id === row.id);
    return machine ? directorySummary(machine) : pickerSummary(row);
  };
  const all = merged && !chosenId && machines.length > 0;
  return (
    <AnchoredMenu
      open={open}
      onClose={() => setPickerOpen(false)}
      anchor={anchor}
      finalFocus={() => anchor ?? true}
    >
      {merged && machines.length > 0 && (
        <MenuItem
          aria-current={all ? "true" : undefined}
          onClick={() => store.desktop.choose(null)}
        >
          All connections
        </MenuItem>
      )}
      {machines.map((machine) => {
        const summary = summaryFor(machine);
        const current = machine.id === chosenId;
        const waiting = rows[machine.id]?.progress?.waiting;
        return (
          <Fragment key={machine.id}>
            <MenuItem
              aria-label={`Connection: ${machine.name}, ${summary.text}${waiting ? ", Update waiting for idle" : ""}`}
              aria-current={current ? "true" : undefined}
              icon={<ConnectionIcon machine={machine.id} />}
              onClick={() => store.desktop.choose(machine.id)}
            >
              <StateDot tone={summary.tone} className="mr-2 inline-block align-[0.05em]" />
              <span className={cx(current && "font-medium")}>{machine.name}</span>
              <span className="text-muted"> · {summary.text}</span>
              {waiting ? " · Update waiting for idle" : null}
              {current ? (
                <Check aria-hidden className="ml-1.5 inline size-3.5 text-accent" />
              ) : null}
            </MenuItem>
            {waiting ? (
              <>
                <MenuItem
                  aria-label={`Cancel update on ${machine.name}`}
                  onClick={() => control(machine.id, "cancel")}
                >
                  Cancel
                </MenuItem>
                <MenuItem
                  aria-label={`Update now on ${machine.name}`}
                  disabled={
                    machine.activity !== "idle" ||
                    (merged
                      ? summary.tone !== "connected"
                      : current && (!status.live || status.tooOld))
                  }
                  onClick={() => control(machine.id, "now")}
                >
                  Update now
                </MenuItem>
              </>
            ) : null}
          </Fragment>
        );
      })}
      {!store.sample && (
        <>
          {machines.length > 0 && <MenuSeparator />}
          <MenuItem
            icon={<Plus />}
            onClick={() => {
              requestAddConnection();
              openSettings("connections");
            }}
          >
            Add a connection…
          </MenuItem>
          <MenuItem icon={<Settings2 />} onClick={() => openSettings("connections")}>
            Manage connections…
          </MenuItem>
        </>
      )}
    </AnchoredMenu>
  );
}
