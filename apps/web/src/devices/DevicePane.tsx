import { useRef, useState, type ReactNode } from "react";
import {
  deviceInputFeature,
  deviceTestControlsFeature,
  deviceUseFeature,
  type Device,
  type DeviceInput,
} from "@whaleshark/protocol";
import { ArrowLeft, Camera, Circle, RotateCwSquare, Square } from "lucide-react";
import { useAttach } from "../composer";
import { hasFeature, useConnection, type Session } from "../sessions";
import { IconButton } from "../ui/IconButton";
import { Bar } from "./Bar";
import { DesktopScreen } from "./DesktopScreen";
import { DeviceScreen, type ScreenHandle } from "./DeviceScreen";
import { DeviceUseLine } from "./DeviceUseLine";
import { photograph } from "./photo";
import { TestConditions } from "./TestConditions";
import type { DevicePort, ShownScreen } from "./source";

const buttons: { label: string; icon: ReactNode; input: DeviceInput }[] = [
  { label: "Back", icon: <ArrowLeft />, input: { type: "key", key: "back" } },
  { label: "Home", icon: <Circle />, input: { type: "key", key: "home" } },
  { label: "Recents", icon: <Square />, input: { type: "key", key: "recents" } },
  { label: "Turn the device", icon: <RotateCwSquare />, input: { type: "rotate" } },
];

/** The screen of one device under its name and buttons. */
export function DevicePane({
  port,
  device,
  session,
  isWindow,
  end,
  children,
}: {
  port: DevicePort;
  device: Device;
  session: Session;
  isWindow: boolean;
  /** Buttons at the end of the bar. */
  end: ReactNode;
  /** The name of the device. */
  children: ReactNode;
}) {
  const screen = useRef<ScreenHandle>(null);
  const [shown, setShown] = useState<ShownScreen>();
  const [isLive, setLive] = useState(false);
  const [isTaking, setTaking] = useState(false);
  const attach = useAttach(session);
  const connection = useConnection();
  const desktop = device.kind === "desktop";
  const takesInput = !desktop && hasFeature(connection, deviceInputFeature);
  const take = async () => {
    setTaking(true);
    const name = `Screen of ${device.name}.png`;
    await attach?.(photograph(port, device.id, name), "The picture of the device did not come.");
    setTaking(false);
  };
  return (
    <>
      <Bar isWindow={isWindow}>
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
        {device.platform === "android" && hasFeature(connection, deviceTestControlsFeature) && (
          <TestConditions device={device} screen={shown} />
        )}
        {attach && (
          <IconButton
            label="Add a picture to your message"
            icon={<Camera />}
            disabled={isTaking}
            className="ml-2"
            onClick={() => void take()}
          />
        )}
        {end}
      </Bar>
      {desktop ? (
        <DesktopScreen port={port} device={device} />
      ) : (
        <DeviceScreen
          ref={screen}
          port={port}
          device={device}
          takesInput={takesInput}
          onLive={setLive}
          onScreen={setShown}
        />
      )}
      {!desktop && hasFeature(connection, deviceUseFeature) && (
        <DeviceUseLine
          device={device}
          session={session}
          giveBack={() => port.giveBack(device.id)}
        />
      )}
    </>
  );
}
