import { useEffect } from "react";
import { PanelRight, PictureInPicture2, X } from "lucide-react";
import { openSession, SourceProvider, useSource, type Session, useSourceState } from "../sessions";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { OwnWindow } from "../ui/OwnWindow";
import { DeviceProvider } from "./context";
import { DeviceView } from "./DeviceView";
import { moveDevicesOut, useMovedOut } from "./moved-out";
import type { DeviceSource } from "./source";

const width = 420;
const height = 900;
/** Room for the bars of the system. */
const spareHeight = 80;

/** The devices of a session beside its conversation. */
export function DeviceTab({ session, leave }: { session: Session | null; leave: () => void }) {
  const movedOut = useMovedOut();
  if (session && movedOut === session.id)
    return (
      <div className="m-auto flex flex-col items-center gap-3 p-4 text-center text-muted">
        The device has a window of its own
        <Button onClick={() => moveDevicesOut(null)}>Show it here</Button>
      </div>
    );
  return (
    <DeviceView
      session={session}
      end={
        session && (
          <IconButton
            label="Open in a window of its own"
            icon={<PictureInPicture2 />}
            onClick={() => {
              moveDevicesOut(session.id);
              leave();
            }}
          />
        )
      }
    />
  );
}

/** The devices of a session in a window of their own, whatever the app shows. */
export function DeviceWindow({
  devicesOf,
  showTab,
}: {
  devicesOf: (machine: string) => DeviceSource | undefined;
  /** Shows the devices beside the conversation that is open. */
  showTab: () => void;
}) {
  const source = useSource();
  const sessions = useSourceState()?.sessions;
  const movedOut = useMovedOut();
  const session = sessions?.find(({ id }) => id === movedOut);
  const isGone = movedOut !== null && sessions !== undefined && !session;
  useEffect(() => {
    if (isGone) moveDevicesOut(null);
  }, [isGone]);
  if (!session) return null;
  const close = () => moveDevicesOut(null);
  const moveBack = () => {
    close();
    openSession(source, session);
    showTab();
    window.focus();
  };
  return (
    <SourceProvider source={source.forMachine?.(session.machine) ?? source}>
      <DeviceProvider source={devicesOf(session.machine)}>
        <OwnWindow
          name="whaleshark-device"
          title="Device · Whaleshark"
          width={width}
          height={Math.min(height, screen.availHeight - spareHeight)}
          onClose={close}
        >
          <div className="flex h-dvh flex-col bg-sheet pt-1.5">
            <DeviceView
              key={session.id}
              session={session}
              isWindow
              end={
                <>
                  <IconButton
                    label="Back beside the conversation"
                    icon={<PanelRight />}
                    onClick={moveBack}
                  />
                  <IconButton label="Close" icon={<X />} onClick={close} />
                </>
              }
            />
          </div>
        </OwnWindow>
      </DeviceProvider>
    </SourceProvider>
  );
}
