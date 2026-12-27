import { useRef } from "react";
import type { Device, DeviceAct, DeviceUse } from "@whaleshark/protocol";
import { Dot, TitleText, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { useDeviceUser } from "./use";

const does: Record<DeviceAct, string> = {
  look: "looks at the screen",
  tap: "taps",
  hold: "presses and holds",
  swipe: "swipes",
  type: "types",
  key: "presses a button",
  turn: "turns the device",
  install: "installs an app",
  open: "opens an app",
  log: "reads the log",
  start: "starts the device",
  stop: "stops the device",
};

function sentence({ act, person }: DeviceUse): string {
  if (!person) return act ? does[act] : "uses the device";
  return person.goesOnIn ? `goes on in ${person.goesOnIn} s` : "waits while you use it";
}

/** The same for a screen reader, without the steps and seconds that change all the time. */
function calmSentence({ person }: DeviceUse): string {
  if (!person) return "uses the device";
  return person.goesOnIn ? "goes on soon" : "waits while you use it";
}

/** The line under a device that says what the agent does there, or that it waits for the person. */
export function DeviceUseLine({
  device: { use, build },
  session,
  giveBack,
}: {
  device: Device;
  session: Session;
  giveBack: () => void;
}) {
  const line = useRef<HTMLDivElement>(null);
  const userOf = useDeviceUser(session);
  const user = use && userOf(use);
  const agent =
    !user || user.isOwn ? (
      "The agent"
    ) : user.title === undefined ? (
      "Another agent"
    ) : (
      <>
        The agent of “<TitleText title={user.title} />”
      </>
    );
  return (
    <div
      ref={line}
      tabIndex={-1}
      className="flex min-h-11 shrink-0 items-center justify-center gap-3 px-4 pb-2 text-small text-muted outline-none"
    >
      <p role="status" className="sr-only">
        {use && (
          <>
            {agent} {calmSentence(use)}
          </>
        )}
      </p>
      {use && (
        <p aria-hidden className="flex min-w-0 items-center gap-1.5">
          {!use.person && <Dot look="working" title="" />}
          <span className="flex min-w-0">
            <span className="truncate">{agent}</span>
            <span className="shrink-0 whitespace-pre tabular-nums"> {sentence(use)}</span>
          </span>
        </p>
      )}
      {use?.person && build?.state !== "installing" && (
        <Button
          variant="primary"
          size="small"
          className="shrink-0"
          onClick={() => {
            line.current?.focus();
            giveBack();
          }}
        >
          Give back
        </Button>
      )}
    </div>
  );
}
