import { useRef, useState, type ReactNode } from "react";
import { localMachine, type ServerState, useBackground, useLinux } from "../desktop";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Select";
import { useDesktop } from "./setup-context";
import { SetUpLinux } from "./SetUpLinux";

/** What a person can expect of a server whose Linux stops with the app. */
export function LinuxLifetime() {
  const { linux } = useDesktop();
  const { on } = useBackground(linux?.background);
  if (!linux) return null;
  return (
    <p className="text-small text-muted">
      {on
        ? "The server runs while Whaleshark does, also when its window is closed. When you quit Whaleshark, agents that are working finish first, and then the server stops. Automations do not run while Windows sleeps."
        : "When you close Whaleshark, agents that are working finish first, and then the server stops. Automations do not run while Whaleshark is closed or Windows sleeps."}
    </p>
  );
}

function Systemd({ id, name, children }: { id: string; name: string; children?: ReactNode }) {
  const { linux } = useDesktop();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const turnOn = async () => {
    setAsking(false);
    setBusy(true);
    setFailure(undefined);
    const reply = await linux!.enableSystemd(id);
    setBusy(false);
    if (!reply.ok) setFailure(reply.message);
  };
  return (
    <>
      {failure && (
        <p role="alert" className="whitespace-pre-line [overflow-wrap:anywhere] text-error">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={busy} onClick={() => setAsking(true)}>
          Turn it on
        </Button>
        {!busy && children}
        {busy && <span role="status">Turning it on and restarting {name}…</span>}
      </div>
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        initialFocus={cancel}
        title={`Turn on systemd in ${name}?`}
        footer={
          <>
            <Button ref={cancel} onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void turnOn()}>
              Turn on and restart {name}
            </Button>
          </>
        }
      >
        <p>
          This restarts {name}. Everything that runs in it now stops, such as open terminals and
          programs, so save your work there first. Windows itself does not restart.
        </p>
      </Dialog>
    </>
  );
}

/** The Linux system that the server of this Windows computer runs in, and what it still needs. */
export function LinuxHere({ state, children }: { state: ServerState; children?: ReactNode }) {
  const { linux } = useDesktop();
  const { systems, chosen, setup } = useLinux(linux);
  if (!linux || state.machine !== localMachine) return null;
  const reason = state.state === "not-installed" ? state.reason : undefined;
  const name = systems.find((system) => system.id === chosen)?.name ?? "Linux";
  if (reason === "no-linux")
    return (
      <SetUpLinux linux={linux} setup={setup}>
        {children}
      </SetUpLinux>
    );
  return (
    <div className="flex flex-col gap-2 text-small [overflow-wrap:anywhere]">
      {systems.length > 1 ? (
        <label className="flex flex-wrap items-center gap-2">
          Linux system
          <Select
            aria-label="Linux system"
            items={systems.map(({ id, name: label }) => ({ value: id, label }))}
            value={chosen}
            onValueChange={(id) => linux.choose(id)}
          />
        </label>
      ) : null}
      {reason === "no-systemd" && chosen ? (
        <Systemd key={chosen} id={chosen} name={name}>
          {children}
        </Systemd>
      ) : (
        children
      )}
    </div>
  );
}
