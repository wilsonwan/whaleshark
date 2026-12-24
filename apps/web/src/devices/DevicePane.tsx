import { useRef, useState, type ReactNode } from "react";
import { deviceInputFeature, type Device, type DeviceInput } from "@whaleshark/protocol";
import { ArrowLeft, Camera, Circle, RotateCwSquare } from "lucide-react";
import { useAttach } from "../composer";
import { hasFeature, useConnection, type Session } from "../sessions";
import { IconButton } from "../ui/IconButton";
import { DeviceScreen, type ScreenHandle } from "./DeviceScreen";
import { photograph } from "./photo";
import type { DevicePort } from "./source";

const buttons: { label: string; icon: ReactNode; input: DeviceInput }[] = [
  { label: "Back", icon: <ArrowLeft />, input: { type: "key", key: "back" } },
  { label: "Home", icon: <Circle />, input: { type: "key", key: "home" } },
  { label: "Turn the device", icon: <RotateCwSquare />, input: { type: "rotate" } },
];

/** The screen of one device under its name and buttons. */
export function DevicePane({
  port,
  device,
  session,
  children,
}: {
  port: DevicePort;
  device: Device;
  session: Session;
  children: ReactNode;
}) {
  const screen = useRef<ScreenHandle>(null);
  const [isLive, setLive] = useState(false);
  const [isTaking, setTaking] = useState(false);
  const attach = useAttach(session);
  const takesInput = hasFeature(useConnection(), deviceInputFeature);
  const take = async () => {
    setTaking(true);
    const name = `Screen of ${device.name}.png`;
    await attach?.(photograph(port, device.id, name), "The picture of the device did not come.");
    setTaking(false);
  };
  return (
    <>
      <div className="flex min-h-9 min-w-0 items-center gap-1 px-2.5">
        <div className="flex min-w-0 flex-1">{children}</div>
        {takesInput &&
          buttons.map(({ label, icon, input }) => (
            <IconButton
              key={label}
              label={label}
              icon={icon}
              disabled={!isLive}
              onClick={() => screen.current?.act(input)}
            />
          ))}
        {attach && (
          <IconButton
            label="Add a picture to your message"
            icon={<Camera />}
            disabled={isTaking}
            className="ml-2"
            onClick={() => void take()}
          />
        )}
      </div>
      <DeviceScreen
        ref={screen}
        port={port}
        device={device}
        takesInput={takesInput}
        onLive={setLive}
      />
    </>
  );
}
