import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  devicePairFeature,
  devicePhonesFeature,
  deviceToolsFeature,
  type DeviceList,
} from "@whaleshark/protocol";
import { Button } from "@base-ui/react/button";
import { ChevronDown } from "lucide-react";
import { localMachine } from "../desktop";
import { useMachines } from "../machines";
import { connectionId, hasFeature, useConnection, type Outcome, type Session } from "../sessions";
import { Revealed } from "../ui/Revealed";
import { Bar } from "./Bar";
import { chooseDevice, useChosenDevice, wholeList } from "./chosen";
import { useDeviceSource } from "./context";
import { DeviceRows } from "./DeviceList";
import { DevicePane } from "./DevicePane";
import { useShowsDevices } from "./offered";
import type { DevicePort } from "./source";
import { useDeviceUser } from "./use";
import { systemOf } from "./words";

interface Place {
  /** Whether it fills a window of its own. */
  isWindow?: boolean;
  /** Buttons that move or close it. */
  end?: ReactNode;
}

/** What is said in place of a device. */
function Words({ isWindow = false, end, children }: Place & { children: ReactNode }) {
  return (
    <>
      {isWindow && (
        <Bar isWindow>
          <span className="flex-1 px-1.5 text-ui font-medium">Devices</span>
          {end}
        </Bar>
      )}
      {children}
    </>
  );
}

export function DeviceView({ session, ...place }: Place & { session: Session | null }) {
  const source = useDeviceSource();
  const connection = connectionId(useConnection());
  const isShown = useShowsDevices();
  const machine = useMachines().machines.find(({ id }) => id === session?.machine);
  const port = useMemo(
    () => (source && connection !== null && isShown ? source(connection) : undefined),
    [source, connection, isShown],
  );
  if (!session) return <p className="m-auto p-4 text-muted">Open a session to see its devices</p>;
  if (!port)
    return (
      <Words {...place}>
        <p className="m-auto p-4 text-muted">Devices show again once connected</p>
      </Words>
    );
  return (
    <Devices
      key={`${session.machine}:${session.id}:${connection}`}
      port={port}
      session={session}
      place={place}
      computer={!machine || machine.id === localMachine ? "this computer" : machine.name}
    />
  );
}

function Devices({
  port,
  session,
  place,
  computer,
}: {
  port: DevicePort;
  session: Session;
  place: Place;
  computer: string;
}) {
  const connection = useConnection();
  const hasPhones = hasFeature(connection, devicePhonesFeature);
  const canPair = hasFeature(connection, devicePairFeature);
  const canSetUp = hasFeature(connection, deviceToolsFeature);
  const userOf = useDeviceUser(session);
  const [outcome, setOutcome] = useState<Outcome<DeviceList>>();
  const choice = useChosenDevice(session);
  useEffect(() => port.watch(setOutcome), [port]);
  const choose = (next: Parameters<typeof chooseDevice>[1]) => chooseDevice(session, next);
  const [waiting, setWaiting] = useState<{ id: string; name: string; list: DeviceList }>();
  const current = outcome?.ok ? outcome.value : undefined;
  const selected = current?.devices.find(
    (device) => device.id === choice || (choice !== undefined && device.offId === choice),
  );
  if (current && selected?.waitsFor && waiting?.id !== selected.id)
    setWaiting({ id: selected.id, name: selected.name, list: current });
  const candidates =
    !selected && waiting && waiting.id === choice
      ? current?.devices.filter(
          (device) =>
            device.kind === "emulator" &&
            !device.offId &&
            device.state !== "off" &&
            device.name === waiting.name &&
            !waiting.list.devices.some((old) => old.id === device.id && old.name === device.name),
        )
      : undefined;
  const chosen = selected ?? (candidates?.length === 1 ? candidates[0] : undefined);
  const cancelled =
    waiting &&
    waiting.id === choice &&
    chosen?.state === "off" &&
    !chosen.waitsFor &&
    !chosen.isStopping;
  useEffect(() => {
    if (cancelled) chooseDevice(session, wholeList);
    else if (chosen && chosen.id !== choice) chooseDevice(session, chosen.id);
  }, [choice, chosen, session, cancelled]);
  if (waiting && waiting.id !== choice) setWaiting(undefined);
  if (!outcome) return <Words {...place}>{null}</Words>;
  if (!outcome.ok)
    return (
      <Words {...place}>
        <p role="alert" className="m-auto p-4 text-center text-muted">
          {outcome.failure.message}
        </p>
      </Words>
    );
  const list = outcome.value;
  const ready = list.devices.filter(({ state }) => state === "ready");
  const shown = ready.filter(({ kind, use }) => kind === "emulator" || (use && userOf(use).isOwn));
  const isOnItsWay = chosen && chosen.state !== "ready";
  const device =
    ready.find(({ id }) => id === chosen?.id) ??
    (choice !== wholeList && !isOnItsWay && shown.length === 1 ? shown[0] : undefined);
  if (!device)
    return (
      <Words {...place}>
        <DeviceRows {...{ port, list, session, computer, hasPhones, canPair, canSetUp, choose }} />
      </Words>
    );
  return (
    <DevicePane
      key={device.id}
      port={port}
      device={device}
      session={session}
      isWindow={place.isWindow ?? false}
      end={place.end}
    >
      <Button
        aria-label={`${device.name}, ${systemOf(device)}. Show all devices`}
        onClick={() => choose(wholeList)}
        className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-row px-1.5 text-ui transition-colors hover:bg-hover"
      >
        <span className="truncate font-medium">
          <Revealed text={device.name} />
        </span>
        {!place.isWindow && <span className="shrink-0 text-muted">{systemOf(device)}</span>}
        <ChevronDown aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />
      </Button>
    </DevicePane>
  );
}
