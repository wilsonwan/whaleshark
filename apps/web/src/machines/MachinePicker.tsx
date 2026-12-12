import { Fragment } from "react";
import { useSetupRows, useUpdateControl } from "../connection/ServerSetup";
import { Button } from "@base-ui/react/button";
import { Check, ChevronDown, Plus, Settings2 } from "lucide-react";
import { machineSummary, type Summary } from "../connection/status";
import { useConnection } from "../sessions/data";
import { openSettings } from "../shell/overlays";
import { cx } from "../ui/classes";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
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

export function MachinePicker({ className }: { className?: string }) {
  const rows = useSetupRows();
  const control = useUpdateControl();
  const store = useMachinesStore();
  const { machines } = useMachines();
  const status = useConnection();
  const open = usePickerOpen();
  if (!store || status.source !== "server") return null;
  const chosenId = status.state.machine;
  const chosen = machines.find((machine) => machine.id === chosenId);
  const summary = chosen && pickerSummary(chosen);
  return (
    <Menu
      open={open}
      onOpenChange={setPickerOpen}
      trigger={
        <Button
          aria-label={
            chosen && summary ? `Machine: ${chosen.name}, ${summary.text}` : "Choose a machine"
          }
          data-machine-picker=""
          className={cx(
            "flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-small text-muted",
            "transition-colors hover:bg-hover hover:text-primary",
            className,
          )}
        >
          {summary && <StateDot tone={summary.tone} />}
          <span className="min-w-0 truncate">{chosen?.name ?? "Machines"}</span>
          <ChevronDown aria-hidden className="size-3 shrink-0" />
        </Button>
      }
    >
      {machines.map((machine) => {
        const summary = pickerSummary(machine);
        const current = machine.id === chosenId;
        const waiting = rows[machine.id]?.progress?.waiting;
        return (
          <Fragment key={machine.id}>
            <MenuItem
              aria-label={`Machine: ${machine.name}, ${summary.text}${waiting ? ", Update waiting for idle" : ""}`}
              aria-current={current ? "true" : undefined}
              icon={<StateDot tone={summary.tone} />}
              onClick={() => store.desktop.choose(machine.id)}
            >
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
                    machine.activity !== "idle" || (current && (!status.live || status.tooOld))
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
    </Menu>
  );
}
