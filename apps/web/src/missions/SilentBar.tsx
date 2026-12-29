import { useRef, useState } from "react";
import { focusComposer } from "../composer";
import { momentText, useMinuteClock } from "../sessions";
import { restart, type Project } from "./acts";
import { StateBar } from "./StateBar";
import { isUnmoved } from "./thread-acts";
import { useProject } from "./use";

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
  const { isAway, isBusy, isRestarting, data } = project;
  const since = data.silentSince ?? null;
  if (since === null && !failure && !(isOwn && isRestarting)) return null;
  async function run() {
    const from = button.current;
    setOwn(true);
    const text = await restart(project);
    setOwn(false);
    setFailure(text);
    if (!text && isUnmoved(from)) focusComposer(session);
  }
  return (
    <StateBar
      label="Silent coordinator"
      words={
        isRestarting
          ? "Restarting…"
          : since === null
            ? "The coordinator could not be restarted."
            : `No sign of the coordinator since ${momentText(since, now)}.`
      }
      action={failure && !isRestarting ? "Try again" : "Restart"}
      button={button}
      disabled={isAway || isBusy}
      failure={isRestarting ? "" : failure}
      onPress={() => void run()}
    />
  );
}
