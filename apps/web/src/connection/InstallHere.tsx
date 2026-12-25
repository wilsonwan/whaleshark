import type { ServerState } from "../desktop/server";
import { ServerSetup, SetupMessage } from "./ServerSetup";

/** The install of a server that a check did not find, its step, or why it cannot start. */
export function InstallHere({ state }: { state: ServerState & { machine: string } }) {
  return (
    <div className="mt-1 flex flex-col gap-1.5">
      <ServerSetup state={state} brief installLabel="Install" />
      <SetupMessage id={state.machine} />
    </div>
  );
}
