import { focusComposer } from "../composer";
import { Button } from "../ui/Button";
import { useCall } from "./act";
import { Failure } from "./rows";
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
    <div
      role="group"
      aria-label="Archived project"
      className="flex flex-col gap-1 rounded-sheet border border-line-strong bg-fill px-4 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-muted">
        This project is archived.
        <Button disabled={shown.offline || busy} onClick={() => void bringBack()}>
          Bring back
        </Button>
      </div>
      <Failure>{failure}</Failure>
    </div>
  );
}
