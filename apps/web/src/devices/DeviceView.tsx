import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  agentDesktopsFeature,
  devicePairFeature,
  devicePhonesFeature,
  deviceToolsFeature,
  type Device,
  type DeviceList,
  deviceHelperSettingsFeature,
} from "@whaleshark/protocol";
import { Button } from "@base-ui/react/button";
import { ChevronDown } from "lucide-react";
import { localMachine } from "../desktop";
import { useMachines } from "../machines";
import {
  connectionId,
  hasFeature,
  useConnection,
  useSource,
  type Outcome,
  type Session,
} from "../sessions";
import { Button as Action } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { Bar } from "./Bar";
import { chooseDevice, sessionDesktop, useChosenDevice, wholeList } from "./chosen";
import { useDeviceSource } from "./context";
import { DesktopRow } from "./DesktopRow";
import { DeviceRows } from "./DeviceList";
import { HelperSettings } from "./ToolsSetup";
import { useMovedOut, moveDevicesOut } from "./moved-out";
import { DevicePane } from "./DevicePane";
import { useShowsDevices } from "./offered";
import type { DevicePort } from "./source";
import { desktopOf } from "./port";
import { useDeviceUser } from "./use";
import { systemOf } from "./words";

interface Place {
  /** Whether it fills a window of its own. */
  isWindow?: boolean;
  fixed?: string | undefined;
  popOut?: (device: Device) => ReactNode;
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
  const sessions = useSource();
  const connection = connectionId(useConnection());
  const desktop = useChosenDevice(session) === sessionDesktop && !place.fixed;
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
        {desktop ? (
          <div className="m-auto max-w-80 space-y-3 p-4 text-center">
            <p role="status" className="text-muted">
              Connection lost. If the computer is asleep, wake it first.
            </p>
            <Action onClick={() => sessions.retryConnection()}>Reconnect</Action>
          </div>
        ) : (
          <p className="m-auto p-4 text-muted">Devices show again once connected</p>
        )}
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
  const selectedHere = useChosenDevice(session);
  const floating = useMovedOut();
  const away =
    !place.isWindow && floating?.machine === session.machine && floating.id === session.id
      ? floating.device
      : undefined;
  const choice = place.fixed ?? (away && away === selectedHere ? wholeList : selectedHere);
  const [off, setOff] = useState(false);
  useEffect(() => port.watch(setOutcome), [port]);
  const desktops = hasFeature(connection, agentDesktopsFeature);
  const desktop =
    desktops && outcome?.ok && session.archivedAt === null
      ? desktopOf(outcome.value, session)
      : undefined;
  useEffect(() => {
    if (choice === undefined && desktop) chooseDevice(session, sessionDesktop);
  }, [choice, desktop, session]);
  const choose = (next: Parameters<typeof chooseDevice>[1]) => {
    if (away && next === away) moveDevicesOut(null);
    chooseDevice(session, next);
  };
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
    if (place.fixed) return;
    if (cancelled) chooseDevice(session, wholeList);
    else if (chosen && chosen.id !== choice) chooseDevice(session, chosen.id);
  }, [choice, chosen, session, cancelled, place.fixed]);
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
  const list = {
    ...outcome.value,
    devices: outcome.value.devices.filter((d) => d.kind !== "desktop"),
  };
  if (desktops && session.archivedAt != null && choice === sessionDesktop)
    return (
      <Words {...place}>
        <p role="status" className="m-auto p-4">
          This session ended. Open another session to see its desktop.
        </p>
      </Words>
    );
  if (desktops && choice === sessionDesktop && !desktop)
    return (
      <Words {...place}>
        <div className="m-auto max-w-full p-4">
          <p role="status" className="p-2">
            The desktop stopped.
          </p>
          <DesktopRow port={port} session={session} setup={list.desktopSetup} choose={choose} />
          <Action variant="quiet" size="small" onClick={() => choose(wholeList)}>
            Show all devices
          </Action>
        </div>
      </Words>
    );
  const ready = list.devices.filter(({ state }) => state === "ready");
  const shown = ready.filter(({ kind, use }) => kind === "emulator" || (use && userOf(use).isOwn));
  const device =
    (choice === sessionDesktop || choice === undefined
      ? desktop
      : ready.find(({ id }) => id === chosen?.id)) ??
    (choice === undefined && shown.length === 1 ? shown[0] : undefined);
  if (!device && place.fixed)
    return (
      <Words {...place}>
        <p role="status" className="m-auto p-4 text-muted">
          This device is no longer available.
        </p>
      </Words>
    );
  if (!device)
    return (
      <Words {...place}>
        {desktops && session.archivedAt === null && (
          <DesktopRow
            port={port}
            session={session}
            desktop={desktop}
            setup={list.desktopSetup}
            choose={choose}
          />
        )}
        {hasFeature(connection, deviceHelperSettingsFeature) && (
          <HelperSettings
            port={port}
            computer={computer}
            list={list}
            canSetUp={canSetUp}
            onOff={setOff}
          />
        )}
        {!off && (
          <DeviceRows
            {...{ port, list, session, computer, hasPhones, canPair, canSetUp, choose, away }}
          />
        )}
      </Words>
    );
  return (
    <DevicePane
      key={device.id}
      port={port}
      device={device}
      session={session}
      isWindow={place.isWindow ?? false}
      end={place.end ?? place.popOut?.(device)}
    >
      {place.fixed ? (
        <span className="truncate px-1.5 text-ui font-medium">
          <Revealed text={device.name} />
        </span>
      ) : (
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
      )}
    </DevicePane>
  );
}
