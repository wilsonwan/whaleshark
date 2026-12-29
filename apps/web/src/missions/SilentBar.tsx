import { useEffect, useRef, useState } from "react";
import { focusComposer } from "../composer";
import { useMinuteClock } from "../sessions";
import { onRestarted, restart, type Project } from "./acts";
import { StateBar } from "./StateBar";
import { useProject } from "./use";

function lastSign(since: number, now: number) {
  const date = new Date(since);
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString(undefined, { timeStyle: "short" })
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Says in the chat of a project that its coordinator gives no sign, and restarts it. */
export function SilentBar({
  session,
  machine,
  mission,
}: {
  session: string;
  machine: string;
  mission: string;
}) {
  const project = useProject(machine, mission);
  return (
    <div role="status" className="empty:hidden">
      {project && project.data.archivedAt === null && <Line session={session} project={project} />}
    </div>
  );
}

function Line({ session, project }: { session: string; project: Project }) {
  const now = useMinuteClock();
  const button = useRef<HTMLButtonElement>(null);
  /** Whether the restart that runs was begun here. */
  const [isOwn, setOwn] = useState(false);
  const [failure, setFailure] = useState("");
  const { isAway, isBusy, isRestarting, data, store, id } = project;
  useEffect(() => {
    if (!failure) return;
    return onRestarted((done) => {
      if (done.store === store && done.id === id) setFailure("");
    });
  }, [failure, store, id]);
  const since = data.silentSince ?? null;
  const running = isOwn || isRestarting;
  if (since === null && !failure && !isOwn) return null;
  async function run() {
    const from = button.current;
    setOwn(true);
    const text = await restart(project);
    setOwn(false);
    setFailure(text);
    if (!text && from && from === document.activeElement) focusComposer(session);
  }
  return (
    <StateBar
      label="Silent coordinator"
      words={
        running
          ? "Restarting…"
          : since === null
            ? "The coordinator could not be restarted."
            : `No sign of the coordinator since ${lastSign(since, now)}.`
      }
      action={failure && !running ? "Try again" : "Restart"}
      button={button}
      disabled={isAway || isBusy || running}
      failure={running ? "" : failure}
      onPress={() => void run()}
    />
  );
}
