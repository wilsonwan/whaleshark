import { useContext, useEffect, useMemo, useState } from "react";
import { type BuildItem, buildsFeature, type Device, type DeviceList } from "@whaleshark/protocol";
import { ChevronDown, LoaderCircle, Package, Smartphone, Tablet } from "lucide-react";
import { connectionId, hasFeature, useConnection, type Outcome } from "../sessions";
import { showToolsTab } from "../shell";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { chooseDevice, DevicesSession } from "./chosen";
import { useDeviceSource } from "./context";
import type { DevicePort } from "./source";
import { placeOf } from "./words";

const endings = {
  replaced: "There is a newer build.",
  gone: "Not kept any more. Ask for a new build.",
};

/** What the card tells when a build is on more than one device. */
const firstOf = ["starting", "installing", "failed", "open"] as const;

const tellingDevice = (list: DeviceList | undefined, build: string) =>
  list?.devices
    .filter((device) => device.build?.id === build)
    .sort((a, b) => firstOf.indexOf(a.build!.state) - firstOf.indexOf(b.build!.state))[0];

function usePort(isReady: boolean): DevicePort | undefined {
  const source = useDeviceSource();
  const status = useConnection();
  const connection = connectionId(status);
  const isOffered = isReady && hasFeature(status, buildsFeature);
  return useMemo(
    () => (source && connection !== null && isOffered ? source(connection) : undefined),
    [source, connection, isOffered],
  );
}

function useDevices(port: DevicePort | undefined): DeviceList | undefined {
  const [seen, setSeen] = useState<{ port: DevicePort; outcome: Outcome<DeviceList> }>();
  useEffect(() => port?.watch((outcome) => setSeen({ port, outcome })), [port]);
  return port && seen?.port === port && seen.outcome.ok ? seen.outcome.value : undefined;
}

function progressOf(device: Device, list: DeviceList): string {
  const { name, state, build, waitsFor } = device;
  if (build?.state === "installing") return `Installing on ${name}`;
  if (build?.state === "open") return `Open on ${name}`;
  if (waitsFor) {
    const other = list.devices.find(({ id }) => id === waitsFor);
    return `Waits until ${other?.name ?? "another device"} stops`;
  }
  if (state === "ready") return `Opening on ${name}`;
  return `Starting ${name}, ${list.emulators?.isSlow ? "which takes some minutes" : "up to a minute"}`;
}

const canOpen = (list: DeviceList) => (device: Device) =>
  device.state === "ready" ||
  (device.kind === "emulator" && !device.isStopping && !list.emulators?.problem);

/** A build that the agent offers at `time`, with what it takes to try it. */
export function BuildCard({ item, time }: { item: BuildItem; time: string }) {
  const session = useContext(DevicesSession);
  const port = usePort(item.state === "ready");
  const list = useDevices(port);
  const [isAsking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const device = tellingDevice(list, item.build);
  const state = device?.build?.state;
  const isOnItsWay = isAsking || state === "starting" || state === "installing";
  const problem = refusal ?? (state === "failed" ? device?.build?.problem : undefined);
  const places = list?.devices.filter(canOpen(list)) ?? [];
  const show = (id?: string) => {
    if (session && id) chooseDevice(session, id);
    showToolsTab("device");
  };
  const open = async (wanted?: string) => {
    if (!port || isOnItsWay) return;
    setRefusal(undefined);
    setAsking(true);
    const outcome = await port.openBuild(item.build, wanted);
    setAsking(false);
    if (!outcome.ok) setRefusal(outcome.failure.message);
    show(outcome.ok ? outcome.value.device : undefined);
  };
  const name = `Build of ${item.name}`;
  if (item.state !== "ready")
    return (
      <section aria-label={name}>
        <p className="text-small text-muted">
          <Revealed text={item.name} /> · {endings[item.state]}
        </p>
      </section>
    );
  return (
    <section
      aria-label={name}
      className="flex max-w-120 flex-wrap items-center gap-x-3.5 gap-y-3 rounded-card bg-fill p-3.5"
    >
      <span className="flex size-11 shrink-0 items-center justify-center rounded-row bg-control text-muted [&_svg]:size-5.5 [&_svg]:stroke-[1.75]">
        <Package aria-hidden />
      </span>
      <span className="flex min-w-32 flex-1 flex-col">
        <span className="flex items-baseline gap-2">
          <span className="truncate font-medium">
            <Revealed text={item.name} />
          </span>
          <span className="shrink-0 text-meta text-muted">{time}</span>
        </span>
        <span role="status" className="text-small wrap-anywhere text-muted">
          {problem ? (
            <span className="text-error">{problem}</span>
          ) : device && list && state !== "failed" ? (
            progressOf(device, list)
          ) : (
            <Revealed text={item.about} />
          )}
        </span>
      </span>
      {port && (
        <span className="flex shrink-0 items-center gap-1">
          {state === "open" ? (
            <Button onClick={() => show(device!.id)}>Show</Button>
          ) : (
            <Button
              variant="primary"
              focusableWhenDisabled
              disabled={isOnItsWay}
              icon={isOnItsWay && <LoaderCircle aria-hidden className="animate-spin" />}
              onClick={() => void open()}
            >
              {!isOnItsWay ? "Open here" : state === "installing" ? "Installing" : "Starting"}
            </Button>
          )}
          {!isOnItsWay && places.length > (state === "open" ? 0 : 1) && (
            <Menu
              align="end"
              trigger={<IconButton label="Choose a device" icon={<ChevronDown />} />}
            >
              {places.map((place) => (
                <MenuItem
                  key={place.id}
                  icon={place.isTablet ? <Tablet /> : <Smartphone />}
                  detail={
                    place.id === device?.id && state === "open"
                      ? "Install and open it again"
                      : placeOf(place)
                  }
                  onClick={() => void open(place.id)}
                >
                  <Revealed text={place.name} />
                </MenuItem>
              ))}
            </Menu>
          )}
        </span>
      )}
    </section>
  );
}
