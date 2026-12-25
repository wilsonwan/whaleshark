import type { Device, DeviceList, DeviceUse } from "@whaleshark/protocol";
import { Smartphone } from "lucide-react";
import { TitleText, type Session } from "../sessions";
import { Revealed } from "../ui/Revealed";
import { Row } from "../ui/Row";
import { EmulatorButtons, StopQuestion, useEmulator } from "./EmulatorRow";
import { EmulatorLimit, EmulatorsProblem } from "./Emulators";
import type { DevicePort } from "./source";
import { useDeviceUser, type DeviceUser } from "./use";
import { systemOf } from "./words";

const stateWords: Record<Exclude<Device["state"], "ready">, string> = {
  off: "Off",
  starting: "Starting",
  unauthorized: "Allow this computer on the phone",
  offline: "Not reachable",
};

function DeviceIcon({ running }: { running: boolean }) {
  return (
    <span className="relative flex">
      <Smartphone aria-hidden />
      {running && (
        <span className="absolute -right-1 -bottom-0.5 size-2 rounded-full bg-accent ring-2 ring-sheet" />
      )}
    </span>
  );
}

function Nothing({ title, hint }: { title: string; hint?: string }) {
  return (
    <div role="status" className="m-auto flex max-w-80 flex-col gap-1 p-4 text-center">
      <p>{title}</p>
      {hint && <p className="text-small text-muted">{hint}</p>}
    </div>
  );
}

function Waits({ blocker, userOf }: { blocker: Device | undefined; userOf: UserOf }) {
  if (!blocker) return "Waits until another one stops";
  const title = blocker.use && userOf(blocker.use).title;
  return title === undefined ? (
    <>Waits until {blocker.name} stops</>
  ) : (
    <>
      Waits until “<TitleText title={title} />” is done with {blocker.name}
    </>
  );
}

type UserOf = (use: DeviceUse) => DeviceUser;

function Details({ device, userOf }: { device: Device; userOf: UserOf }) {
  const { state, use, isStopping, failure } = device;
  const user = use && userOf(use);
  const word = isStopping ? "Stopping" : state === "ready" ? "" : stateWords[state];
  return (
    <>
      {[systemOf(device), failure ? "" : word].filter(Boolean).join(" · ")}
      {failure && (
        <>
          {" · "}
          <span className="text-error">
            {failure === "start" ? "Did not start" : "Stopped by itself"}
          </span>
        </>
      )}
      {user && (
        <>
          {" · "}
          {user.isOwn ? (
            "the agent uses it"
          ) : user.title === undefined ? (
            "another agent uses it"
          ) : (
            <>
              “<TitleText title={user.title} />” uses it
            </>
          )}
        </>
      )}
    </>
  );
}

function DeviceRow({
  port,
  device,
  list,
  userOf,
  choose,
}: {
  port: DevicePort;
  device: Device;
  list: DeviceList;
  userOf: UserOf;
  choose: (device: string) => void;
}) {
  const { id, name, state, kind, use, waitsFor } = device;
  const doing = useEmulator(port, device, choose);
  const isReady = state === "ready";
  return (
    <li>
      <Row
        className="min-h-13"
        icon={<DeviceIcon running={isReady} />}
        title={<Revealed text={name} />}
        detail={
          doing.isAsking && use ? (
            <StopQuestion user={userOf(use)} />
          ) : waitsFor ? (
            <Waits blocker={list.devices.find((each) => each.id === waitsFor)} userOf={userOf} />
          ) : (
            <Details device={device} userOf={userOf} />
          )
        }
        onClick={isReady ? () => choose(id) : undefined}
        end={
          list.emulators &&
          kind === "emulator" && (
            <EmulatorButtons device={device} doing={doing} canStart={!list.emulators.problem} />
          )
        }
      />
      {doing.problem && (
        <p role="alert" className="px-2.5 pb-2 text-small text-error">
          {doing.problem}
        </p>
      )}
    </li>
  );
}

export function DeviceRows({
  port,
  list,
  session,
  computer,
  choose,
}: {
  port: DevicePort;
  list: DeviceList;
  session: Session;
  computer: string;
  choose: (device: string) => void;
}) {
  const userOf = useDeviceUser(session);
  const { tools, devices, emulators } = list;
  if (tools === "missing")
    return <Nothing title={`There are no Android tools on ${computer} yet`} />;
  if (tools === "failed")
    return <Nothing title={`The Android tools on ${computer} do not answer`} />;
  if (!devices.length && !emulators?.problem)
    return emulators ? (
      <Nothing
        title={`There is no emulator on ${computer} yet`}
        hint="Make one in Android Studio, and it appears here."
      />
    ) : (
      <Nothing
        title={`No emulator runs on ${computer}`}
        hint="Start one there, and it appears here."
      />
    );
  return (
    <div className="min-h-0 flex-1 overflow-auto p-2">
      {emulators?.problem && <EmulatorsProblem problem={emulators.problem} computer={computer} />}
      {devices.length > 0 && (
        <ul aria-label="Devices">
          {devices.map((device) => (
            <DeviceRow key={device.id} {...{ port, device, list, userOf, choose }} />
          ))}
        </ul>
      )}
      {emulators && !emulators.problem && (
        <EmulatorLimit port={port} emulators={emulators} computer={computer} />
      )}
    </div>
  );
}
