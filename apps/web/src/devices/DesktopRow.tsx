import { useState } from "react";
import type { Device, DeviceList } from "@whaleshark/protocol";
import { Monitor } from "lucide-react";
import type { Session } from "../sessions";
import { Command } from "../ui/Command";
import { Row } from "../ui/Row";
import { sessionDesktop } from "./chosen";
import type { DevicePort } from "./source";
import { bareId } from "./use";
import { EmulatorButtons, useEmulator } from "./EmulatorRow";

export function DesktopRow({
  port,
  session,
  setup,
  desktop,
  choose,
}: {
  port: DevicePort;
  session: Session;
  setup: DeviceList["desktopSetup"];
  desktop?: Device | undefined;
  choose: (choice: typeof sessionDesktop) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const start = async () => {
    setBusy(true);
    const result = await port.startDesktop(bareId(session.id));
    setBusy(false);
    if (result.ok) choose(sessionDesktop);
    else setProblem(result.failure.message);
  };
  return (
    <div className="max-h-[50vh] shrink-0 overflow-auto border-b border-line p-2">
      {desktop ? (
        <Running port={port} desktop={desktop} open={() => choose(sessionDesktop)} />
      ) : (
        <>
          <Row
            icon={<Monitor />}
            title={busy ? "Starting desktop…" : "Start Linux desktop"}
            detail="For this session"
            disabled={busy}
            onClick={() => void start()}
          />
          {setup && (
            <div className="space-y-2 p-2 text-small">
              <p>
                {setup.forVideo
                  ? `Install ${setup.missing.join(", ")} for a smoother picture.`
                  : `Missing programs: ${setup.missing.join(", ")}`}
              </p>
              {setup.command && <Command text={setup.command} />}
            </div>
          )}
          {problem && (
            <p role="alert" className="p-2 text-small text-error">
              {problem}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Running({ port, desktop, open }: { port: DevicePort; desktop: Device; open: () => void }) {
  const doing = useEmulator(port, desktop, open);
  return (
    <>
      <Row
        icon={<Monitor />}
        title="Linux desktop"
        detail={doing.isAsking ? "The agent uses it. Stop it?" : "Watch this session"}
        onClick={open}
        end={<EmulatorButtons device={desktop} doing={doing} canStart={false} />}
      />
      {doing.problem && <p role="alert">{doing.problem}</p>}
    </>
  );
}
