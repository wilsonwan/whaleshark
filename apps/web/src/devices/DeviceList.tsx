import type { Device, DeviceList, DeviceUse } from "@whaleshark/protocol";
import { Smartphone } from "lucide-react";
import { TitleText, type Session } from "../sessions";
import { Revealed } from "../ui/Revealed";
import { Row } from "../ui/Row";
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

function Details({ device, userOf }: { device: Device; userOf: (use: DeviceUse) => DeviceUser }) {
  const { state, use } = device;
  const user = use && userOf(use);
  const facts = [systemOf(device), state === "ready" ? "" : stateWords[state]];
  return (
    <>
      {facts.filter(Boolean).join(" · ")}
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

export function DeviceRows({
  list,
  session,
  computer,
  choose,
}: {
  list: DeviceList;
  session: Session;
  computer: string;
  choose: (device: string) => void;
}) {
  const userOf = useDeviceUser(session);
  if (list.tools === "missing")
    return <Nothing title={`There are no Android tools on ${computer} yet`} />;
  if (list.tools === "failed")
    return <Nothing title={`The Android tools on ${computer} do not answer`} />;
  if (!list.devices.length)
    return (
      <Nothing
        title={`No emulator runs on ${computer}`}
        hint="Start one there, and it appears here."
      />
    );
  return (
    <ul aria-label="Devices" className="min-h-0 flex-1 overflow-auto p-2">
      {list.devices.map((device) => {
        const { id, name, state } = device;
        const isReady = state === "ready";
        return (
          <li key={id}>
            <Row
              className="min-h-13"
              icon={<DeviceIcon running={isReady} />}
              title={<Revealed text={name} />}
              detail={<Details device={device} userOf={userOf} />}
              onClick={isReady ? () => choose(id) : undefined}
            />
          </li>
        );
      })}
    </ul>
  );
}
