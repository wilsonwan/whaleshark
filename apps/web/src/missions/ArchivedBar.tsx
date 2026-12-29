import { focusComposer } from "../composer";
import { useCall } from "./act";
import { StateBar } from "./StateBar";
import { useMission, useSessionsOf } from "./use";

/** What stands in the place of the message box while a project is archived. */
export function ArchivedBar({
  machine,
  id,
  session: own,
}: {
  machine: string;
  id: string;
  /** The session whose message box gets the focus after. The coordinator when missing. */
  session?: string | undefined;
}) {
  const shown = useMission(id);
  const { whole } = useSessionsOf(machine);
  const { busy, failure, call } = useCall(shown?.store);
  if (!shown) return null;
  const { session } = shown.row.data;
  async function bringBack() {
    const result = await call("missions.archive", { id, archived: false });
    const box = own ?? (session === null ? undefined : whole(session));
    if (result && box !== undefined) focusComposer(box);
  }
  return (
    <StateBar
      label="Archived project"
      words="This project is archived."
      action="Bring back"
      disabled={shown.offline || busy}
      failure={failure}
      onPress={() => void bringBack()}
    />
  );
}
