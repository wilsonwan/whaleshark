import { useContext, useState } from "react";
import { type BuildItem, buildsFeature, type Device, type DeviceList } from "@whaleshark/protocol";
import { ChevronDown, LoaderCircle, Package, Smartphone, Tablet } from "lucide-react";
import { showToolsTab } from "../shell";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import {
  type BuildChoice,
  chooseBuildDevice,
  chooseDevice,
  DevicesSession,
  useBuildChoice,
} from "./chosen";
import { useDevicePort, useDevices } from "./port";
import { placeOf } from "./words";

const endings = {
  replaced: "There is a newer build.",
  gone: "Not kept any more. Ask for a new build.",
};

function tellingDevice(list: DeviceList | undefined, build: string, latest?: BuildChoice) {
  const matches = list?.devices.filter((device) => device.build?.id === build);
  // Only an emulator gets another id when it starts or stops. Where the one asked for is gone, a
  // failure of an emulator must not hide behind an older success elsewhere.
  const renamed = latest?.device
    ? matches?.filter((device) => device.kind === "emulator")
    : undefined;
  return (
    matches?.find((device) => device.build?.state === "starting") ??
    matches?.find((device) => device.build?.state === "installing") ??
    matches?.find((device) => device.id === latest?.device) ??
    matches?.find((device) => device.id === latest?.requested) ??
    renamed?.find((device) => device.build?.state === "failed") ??
    renamed?.[0] ??
    matches?.find((device) => device.build?.state === "open") ??
    matches?.[0]
  );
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
  const port = useDevicePort(buildsFeature, item.state === "ready");
  const list = useDevices(port);
  const [isAsking, setAsking] = useState(false);
  const latest = useBuildChoice(session, item.build);
  const device = tellingDevice(list, item.build, latest);
  const state = device?.build?.state;
  const isOnItsWay = isAsking || state === "starting" || state === "installing";
  const problem = latest?.refusal ?? (state === "failed" ? device?.build?.problem : undefined);
  const places = list?.devices.filter(canOpen(list)) ?? [];
  const isOpen = (place: Device) => place.build?.id === item.build && place.build.state === "open";
  const show = (id: string, requested?: string) => {
    chooseBuildDevice(session, item.build, { device: id, requested });
    if (session) chooseDevice(session, id);
    showToolsTab("device");
  };
  const open = async (wanted?: string) => {
    if (!port || isOnItsWay) return;
    chooseBuildDevice(session, item.build, { requested: wanted });
    setAsking(true);
    const outcome = await port.openBuild(item.build, wanted);
    setAsking(false);
    if (outcome.ok) show(outcome.value.device, wanted);
    else {
      chooseBuildDevice(session, item.build, { refusal: outcome.failure.message });
      showToolsTab("device");
    }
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
          {!isOnItsWay && (places.length > (state === "open" ? 0 : 1) || places.some(isOpen)) && (
            <Menu
              align="end"
              trigger={<IconButton label="Choose a device" icon={<ChevronDown />} />}
            >
              {places.map((place) => {
                const canShow = place.id !== device?.id && isOpen(place);
                return (
                  <MenuItem
                    key={place.id}
                    icon={place.isTablet ? <Tablet /> : <Smartphone />}
                    detail={
                      place.id === device?.id && state === "open"
                        ? "Install and open it again"
                        : canShow
                          ? "Show"
                          : placeOf(place)
                    }
                    onClick={() => (canShow ? show(place.id) : void open(place.id))}
                  >
                    <Revealed text={place.name} />
                  </MenuItem>
                );
              })}
            </Menu>
          )}
        </span>
      )}
    </section>
  );
}
