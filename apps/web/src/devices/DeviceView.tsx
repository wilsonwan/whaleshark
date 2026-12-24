import { useEffect, useMemo, useState } from "react";
import type { DeviceList } from "@whaleshark/protocol";
import { Button } from "@base-ui/react/button";
import { ChevronDown } from "lucide-react";
import { localMachine } from "../desktop/server";
import { useMachines } from "../machines/context";
import { connectionId, useConnection, type Outcome, type Session } from "../sessions";
import { Revealed } from "../ui/Revealed";
import { useDeviceSource } from "./context";
import { DeviceRows } from "./DeviceList";
import { DeviceScreen } from "./DeviceScreen";
import { useShowsDevices } from "./offered";
import type { DevicePort } from "./source";
import { systemOf } from "./words";

/** The person asked for the list, also where only one device can be shown. */
const wholeList = Symbol("list");
type Choice = string | typeof wholeList;

/** What the person chose in each session. */
const chosen = new Map<string, Choice>();

export function DeviceView({ session }: { session: Session | null }) {
  const source = useDeviceSource();
  const connection = connectionId(useConnection());
  const isShown = useShowsDevices();
  const machine = useMachines().machines.find(({ id }) => id === session?.machine);
  const port = useMemo(
    () => (source && connection !== null && isShown ? source(connection) : undefined),
    [source, connection, isShown],
  );
  if (!session) return <p className="m-auto p-4 text-muted">Open a session to see its devices</p>;
  if (!port) return <p className="m-auto p-4 text-muted">Devices show again once connected</p>;
  return (
    <Devices
      key={`${session.machine}:${session.id}:${connection}`}
      port={port}
      place={`${session.machine}:${session.id}`}
      computer={!machine || machine.id === localMachine ? "this computer" : machine.name}
    />
  );
}

function Devices({ port, place, computer }: { port: DevicePort; place: string; computer: string }) {
  const [outcome, setOutcome] = useState<Outcome<DeviceList>>();
  const [choice, setChoice] = useState(chosen.get(place));
  useEffect(() => port.watch(setOutcome), [port]);
  const choose = (next: Choice) => {
    chosen.set(place, next);
    setChoice(next);
  };
  if (!outcome) return null;
  if (!outcome.ok)
    return (
      <p role="alert" className="m-auto p-4 text-center text-muted">
        {outcome.failure.message}
      </p>
    );
  const list = outcome.value;
  const ready = list.devices.filter(({ state }) => state === "ready");
  const device =
    ready.find(({ id }) => id === choice) ??
    (choice !== wholeList && ready.length === 1 ? ready[0] : undefined);
  if (!device) return <DeviceRows list={list} computer={computer} choose={choose} />;
  return (
    <>
      <div className="flex min-h-9 min-w-0 items-center px-2.5">
        <Button
          aria-label={`${device.name}, ${systemOf(device)}. Show all devices`}
          onClick={() => choose(wholeList)}
          className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-row px-1.5 text-ui transition-colors hover:bg-hover"
        >
          <span className="truncate font-medium">
            <Revealed text={device.name} />
          </span>
          <span className="shrink-0 text-muted">{systemOf(device)}</span>
          <ChevronDown aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />
        </Button>
      </div>
      <DeviceScreen key={device.id} port={port} device={device} />
    </>
  );
}
