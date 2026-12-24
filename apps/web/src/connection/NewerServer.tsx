import { compareVersions, parseVersion } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { inSentence, type MachineSummary, useMachines, useMachinesStore } from "../machines";
import { Button } from "../ui/Button";
import { canCheck, check, useUpdate } from "../update";
import { useDesktop } from "./setup-context";

type Dismissed = ReadonlySet<number>;

const none: Dismissed = new Set();
const dismissedFor = new WeakMap<object, Dismissed>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function dismiss(store: object, connection: number) {
  dismissedFor.set(store, new Set([...(dismissedFor.get(store) ?? none), connection]));
  for (const listener of listeners) listener();
}

function isOlderOrSame(server: string, app?: string) {
  const [there, here] = [parseVersion(server), app && parseVersion(app)];
  return !!there && !!here && compareVersions(there, here) <= 0;
}

interface NewerServer {
  machine: MachineSummary;
  version: string;
  connection: number;
}

/** The servers that sent something this app could not read, because they are newer than it. */
export function useNewerServers(): NewerServer[] {
  const store = useMachinesStore();
  const { machines } = useMachines();
  const { app } = useDesktop();
  const dismissed = useSyncExternalStore(
    subscribe,
    () => (store && dismissedFor.get(store)) ?? none,
  );
  return machines.flatMap((machine) => {
    const { active, state } = machine;
    if (!active || state.state !== "connected" || !state.dropped) return [];
    const { connection, server } = state;
    if (isOlderOrSame(server.version, app?.version) || dismissed.has(connection)) return [];
    return [{ machine, version: server.version, connection }];
  });
}

export function newerServersText(newer: readonly NewerServer[]) {
  const [first] = newer;
  return newer.length === 1 && first
    ? `the server on ${inSentence(first.machine.name)} is newer than this app`
    : `${newer.length} servers are newer than this app`;
}

export function NewerServer({ id, onCheck }: { id: string; onCheck: () => void }) {
  const store = useMachinesStore();
  const { app, update } = useDesktop();
  const updateState = useUpdate();
  const newer = useNewerServers().find(({ machine }) => machine.id === id);
  if (!store || !newer) return null;
  const versionInBrackets = (version?: string) => (version ? ` (${version})` : "");
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-small">
      <p className="min-w-60 flex-1 text-primary">
        The server{versionInBrackets(newer.version)} is newer than this app
        {versionInBrackets(app?.version)}, so some things may be missing. Update this app.
      </p>
      <div className="flex flex-wrap gap-1.5">
        {update && canCheck(updateState) && (
          <Button
            variant="primary"
            onClick={() => {
              check();
              onCheck();
            }}
          >
            Check for updates
          </Button>
        )}
        <Button onClick={() => dismiss(store, newer.connection)}>Dismiss</Button>
      </div>
    </div>
  );
}
