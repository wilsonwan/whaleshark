import { Check } from "lucide-react";
import { ConnectionNotice, LinuxLifetime, SetupMessage } from "../connection";
import { Button } from "../ui/Button";

export type ServerStanding = "running" | "checking" | "stopped";

/** The server on this computer, or with `client` the one of the connection that is added. */
export function ComputerStep({
  client,
  noLinux,
  added,
  standing,
  onAdd,
}: {
  client: boolean;
  noLinux: boolean;
  added: boolean;
  standing: ServerStanding;
  /** Opens the form for another connection. */
  onAdd: () => void;
}) {
  if (client && !added)
    return (
      <div>
        <Button variant="primary" onClick={onAdd}>
          Add a connection
        </Button>
      </div>
    );
  if (standing === "checking") return <p className="text-muted">Checking…</p>;
  if (standing === "running")
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="flex items-center gap-2">
          <Check aria-hidden className="size-4 text-done" />
          {client ? "Connected" : "Whaleshark is running on this computer"}
        </p>
        {!client && <SetupMessage />}
        {!client && <LinuxLifetime />}
      </div>
    );
  return (
    <>
      <div className="-mx-2">
        <ConnectionNotice hasData={false} />
      </div>
      {noLinux && (
        <div>
          <Button onClick={onAdd}>Add a connection</Button>
        </div>
      )}
    </>
  );
}
