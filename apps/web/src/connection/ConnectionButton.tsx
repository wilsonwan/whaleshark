import { Button } from "@base-ui/react/button";
import { Server } from "lucide-react";
import { useMachines, useMachinesStore } from "../machines/context";
import { useConnection } from "../sessions/data";
import { openSettings } from "../shell/overlays";
import { cx } from "../ui/classes";
import { Tooltip } from "../ui/Tooltip";
import { connectionSummary, machineSummary, toneDot } from "./status";

/**
  The sidebar footer's Connections button. Its icon carries a dot in the colour of the state,
  and its label and tooltip give the state in words. It opens the Connections page.
*/
export function ConnectionButton() {
  const connection = useConnection();
  const status = useMachinesStore()?.sample ? { source: "sample" as const } : connection;
  const { machines } = useMachines();
  const off = machines.find(
    ({ id, active }) => !active && status.source === "server" && id === status.state.machine,
  );
  const { text, tone } = off ? machineSummary(off) : connectionSummary(status);
  return (
    <Tooltip content={text} side="top">
      <Button
        aria-label={`Connections: ${text}`}
        data-connection-tone={tone}
        onClick={() => openSettings("connections")}
        className={cx(
          "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-small",
          "text-muted transition-colors hover:bg-hover hover:text-primary",
        )}
      >
        <span aria-hidden className="relative flex shrink-0">
          <Server className="size-4 stroke-[1.75]" />
          <span
            data-dot=""
            className={cx(
              "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-surface",
              toneDot[tone],
            )}
          />
        </span>
        <span className="min-w-0 truncate">{text}</span>
      </Button>
    </Tooltip>
  );
}
