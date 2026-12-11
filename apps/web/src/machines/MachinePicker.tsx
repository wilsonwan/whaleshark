import { Button } from "@base-ui/react/button";
import { Check, ChevronDown, Plus, Settings2 } from "lucide-react";
import { machineSummary } from "../connection/status";
import { useConnection } from "../sessions/data";
import { openSettings } from "../shell/overlays";
import { cx } from "../ui/classes";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { useMachines, useMachinesStore } from "./context";
import { enterMachine, leaveMachine } from "./memory";
import { setPickerOpen, usePickerOpen } from "./picker";
import { requestAddConnection } from "./request";
import { StateDot } from "./StateDot";

/**
  The sidebar's machine picker: a button with the chosen machine's name and a dot in the colour
  of its state, and a menu of every machine with its state, the choice of a new connection and
  the Connections page. Missing where there are no machines, as with sample data.
*/
export function MachinePicker({ className }: { className?: string }) {
  const store = useMachinesStore();
  const { machines } = useMachines();
  const status = useConnection();
  const open = usePickerOpen();
  if (!store || status.source !== "server") return null;
  const chosenId = status.state.machine;
  const chosen = machines.find((machine) => machine.id === chosenId);
  if (!chosen) return null;
  const { text, tone } = machineSummary(chosen);
  const choose = (id: string) => {
    if (id !== chosenId) {
      leaveMachine(chosenId);
      enterMachine(id);
    }
    store.desktop.choose(id);
  };
  return (
    <Menu
      open={open}
      onOpenChange={setPickerOpen}
      trigger={
        <Button
          aria-label={`Machine: ${chosen.name}, ${text}`}
          data-machine-picker=""
          className={cx(
            "flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-small text-muted",
            "transition-colors hover:bg-hover hover:text-primary",
            className,
          )}
        >
          <StateDot tone={tone} />
          <span className="min-w-0 truncate">{chosen.name}</span>
          <ChevronDown aria-hidden className="size-3 shrink-0" />
        </Button>
      }
    >
      {machines.map((machine) => {
        const summary = machineSummary(machine);
        const current = machine.id === chosenId;
        return (
          <MenuItem
            key={machine.id}
            aria-label={`Machine: ${machine.name}, ${summary.text}`}
            aria-current={current ? "true" : undefined}
            icon={<StateDot tone={summary.tone} />}
            onClick={() => choose(machine.id)}
          >
            <span className={cx(current && "font-medium")}>{machine.name}</span>
            <span className="text-muted"> · {summary.text}</span>
            {current ? <Check aria-hidden className="ml-1.5 inline size-3.5 text-accent" /> : null}
          </MenuItem>
        );
      })}
      <MenuSeparator />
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
