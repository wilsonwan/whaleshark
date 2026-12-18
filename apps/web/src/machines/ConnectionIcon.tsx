import { machineIconOf, type MachineIcon } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import {
  CircuitBoard,
  Cloud,
  Container,
  createLucideIcon,
  Laptop,
  Monitor,
  PcCase,
  Server,
  type LucideIcon,
} from "lucide-react";
import { localMachine } from "../desktop/server";
import { useConnection, useSource } from "../sessions/data";
import { useMachines, useMachinesStore } from "./context";

const MiniPc = createLucideIcon("mini-pc", [
  ["rect", { x: "3", y: "7", width: "18", height: "10", rx: "2", key: "case" }],
  ["path", { d: "M7 12h5", key: "slot" }],
  ["path", { d: "M17 12h.01", key: "button" }],
  ["path", { d: "M7 17v2", key: "left-foot" }],
  ["path", { d: "M17 17v2", key: "right-foot" }],
]);

const Penguin = createLucideIcon("penguin", [
  [
    "path",
    {
      d: "M12 2C9.2 2 8 4 8 6.5c0 3.5-3.5 5.5-3.5 10C4.5 19 6 21 8 21h8c2 0 3.5-2 3.5-4.5 0-4.5-3.5-6.5-3.5-10C16 4 14.8 2 12 2Z",
      key: "body",
    },
  ],
  ["path", { d: "M10.5 6.5h.01", key: "left-eye" }],
  ["path", { d: "M13.5 6.5h.01", key: "right-eye" }],
  ["path", { d: "m10.5 9.5 1.5 1.5 1.5-1.5", key: "beak" }],
  ["path", { d: "M9 21c-.5-4 1-6 3-6s3.5 2 3 6", key: "belly" }],
]);

export const iconChoices: Record<MachineIcon, { label: string; Icon: LucideIcon }> = {
  server: { label: "Server", Icon: Server },
  cloud: { label: "Cloud", Icon: Cloud },
  desktop: { label: "Desktop", Icon: Monitor },
  laptop: { label: "Laptop", Icon: Laptop },
  "mini-pc": { label: "Mini PC", Icon: MiniPc },
  workstation: { label: "Workstation", Icon: PcCase },
  linux: { label: "Linux", Icon: Penguin },
  board: { label: "Raspberry Pi or other board", Icon: CircuitBoard },
  container: { label: "Container", Icon: Container },
};

/** The icon of a connection whose server has not said what it runs on. */
export function useFallbackIcon(id?: string | null): MachineIcon {
  const store = useMachinesStore();
  return id === localMachine && store ? "desktop" : "server";
}

function useMachineIcon(machine?: string | null): MachineIcon {
  const status = useConnection();
  const source = useSource();
  const connected = status.source === "server" ? status.state.machine : null;
  const id = machine === undefined ? (source.machineId ?? connected) : machine;
  const row = useSyncExternalStore(source.subscribe, () =>
    source.getState()?.machines.find((machine) => machine.id === id),
  );
  const { machines } = useMachines();
  const fallback = useFallbackIcon(id);
  const saved = row?.icon ?? machines.find((machine) => machine.id === id)?.icon;
  const connection =
    row?.connection ??
    (status.source === "server" && status.state.machine === id ? status : undefined);
  const reported = connection?.source === "server" ? connection : undefined;
  return (reported && machineIconOf(reported)) ?? saved ?? fallback;
}

/** Draws the icon of a connection, by default the one in use. It has the size and line weight of any other icon in its place. */
export function ConnectionIcon({
  machine,
  className,
}: {
  machine?: string | null;
  className?: string;
}) {
  const { Icon } = iconChoices[useMachineIcon(machine)];
  return <Icon aria-hidden className={className} />;
}
