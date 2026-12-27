import { Button } from "@base-ui/react/button";
import { Server } from "lucide-react";
import { useMachines, useMachinesStore } from "../machines/context";
import { useConnection } from "../sessions";
import { openSettings } from "../shell/overlays";
import { cx } from "../ui/classes";
import { Tooltip } from "../ui/Tooltip";
import { newerServersText, useNewerServers } from "./NewerServer";
import { useInstallStep } from "./ServerSetup";
import { connectionSummary, installingSummary, machineSummary, toneDot } from "./status";

export function ConnectionButton() {
  const connection = useConnection();
  const status = useMachinesStore()?.sample ? { source: "sample" as const } : connection;
  const { machines } = useMachines();
  const id = status.source === "server" ? status.state.machine : undefined;
  const machine = machines.find((m) => m.id === id);
  const step = useInstallStep(id);
  const summary =
    machine && !machine.active
      ? machineSummary(machine)
      : step
        ? installingSummary
        : connectionSummary(status);
  const { tone } = summary;
  const newer = useNewerServers();
  const state = machine && step ? `Installing on ${machine.name}… ${step}` : summary.text;
  const text = newer.length ? `${state}, ${newerServersText(newer)}` : state;
  return (
    <Tooltip content={text} side="top">
      <Button
        aria-label={`Connections: ${text}`}
        data-connection-tone={tone}
        onClick={() => openSettings("connections")}
        className={cx(
          "flex size-(--icon-button-size) shrink-0 items-center justify-center rounded-(--icon-button-radius)",
          "text-muted transition-colors hover:bg-hover hover:text-primary",
        )}
      >
        <span aria-hidden className="relative flex shrink-0">
          <Server className="size-(--icon-button-icon) stroke-[1.75]" />
          <span
            data-dot=""
            className={cx(
              "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-window",
              newer.length && tone === "connected" ? "bg-working" : toneDot[tone],
            )}
          />
        </span>
      </Button>
    </Tooltip>
  );
}
