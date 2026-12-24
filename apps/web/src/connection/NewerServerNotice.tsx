import { compareVersions, parseVersion } from "@whaleshark/protocol";
import { useState } from "react";
import { useMachines, useMachinesStore } from "../machines/context";
import type { MachinesStore } from "../machines/store";
import { inSentence } from "../machines/name";
import { Button } from "../ui/Button";
import { canCheck, check, useUpdate } from "../update/current";
import { localMachine } from "../desktop/server";
import { useDesktop } from "./setup-context";

const dismissedFor = new WeakMap<MachinesStore, Set<number>>();

function dismissed(store: MachinesStore) {
  let connections = dismissedFor.get(store);
  if (!connections) {
    connections = new Set();
    dismissedFor.set(store, connections);
  }
  return connections;
}

function isOlderOrSame(server: string, app?: string) {
  const [there, here] = [parseVersion(server), app && parseVersion(app)];
  return !!there && !!here && compareVersions(there, here) <= 0;
}

export function NewerServerNotice() {
  const store = useMachinesStore();
  const { machines } = useMachines();
  const { app, update } = useDesktop();
  const updateState = useUpdate();
  const [, setDismissals] = useState(0);
  if (!store) return null;
  const shown = machines.flatMap((machine) =>
    machine.active &&
    machine.state.state === "connected" &&
    machine.state.dropped &&
    !isOlderOrSame(machine.state.server.version, app?.version) &&
    !dismissed(store).has(machine.state.connection)
      ? [{ machine, state: machine.state }]
      : [],
  );
  return shown.map(({ machine, state }) => {
    const where =
      machine.id === localMachine ? "This server" : "The server on " + inSentence(machine.name);
    const versions = [
      "Server " + state.server.version,
      ...(app ? ["app " + app.version] : []),
    ].join(", ");
    return (
      <section
        key={state.connection}
        aria-label="Newer server"
        className="mx-2 mb-2 flex flex-col gap-2 rounded-card bg-fill p-3 text-small"
      >
        <p className="font-medium text-primary">
          {where} is newer than this app, so some things may be missing. Update this app.
        </p>
        <p className="text-muted">{versions}.</p>
        <div className="flex flex-wrap gap-1.5">
          {update && canCheck(updateState) && (
            <Button variant="primary" onClick={check}>
              Check for updates
            </Button>
          )}
          <Button
            onClick={() => {
              dismissed(store).add(state.connection);
              setDismissals((count) => count + 1);
            }}
          >
            Dismiss
          </Button>
        </div>
      </section>
    );
  });
}
