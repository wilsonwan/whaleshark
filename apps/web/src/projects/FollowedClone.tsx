import { useEffect, useEffectEvent, useState } from "react";
import { type Clone, unknownClone, useClones, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { CloneItem } from "./Clones";
import { watchClone } from "./followed-clones";
import { ComingTo } from "./ProjectComputers";

/** The clone that was just started here, until it is a project, failed or was cancelled. */
export function FollowedClone({
  id,
  since,
  onArrived,
  onAgain,
  onEnded,
}: {
  id: string;
  /** The revision of the clones when it was started. A later one without it means it is gone. */
  since: number;
  onArrived: (project: string) => void;
  onAgain: (id: string) => void;
  /** It was cancelled or taken back, or is unknown, with the reason why. */
  onEnded: (why?: string) => void;
}) {
  const source = useSource();
  const snapshot = useClones();
  const [failed, setFailed] = useState<Clone>();
  const found = snapshot.clones.find((one) => one.id === id);
  if (found?.state === "failed" && found !== failed) setFailed(found);
  const job = found ?? failed;

  const arrive = useEffectEvent(onArrived);
  useEffect(() => watchClone(id, (project) => arrive(project)), [id]);
  const isCancelled = job?.state === "cancelled";
  const isUnknown = !job && snapshot.current && snapshot.revision > since;
  const end = useEffectEvent(onEnded);
  useEffect(() => {
    if (isCancelled) end();
    else if (isUnknown) end(unknownClone);
  }, [isCancelled, isUnknown]);

  if (!job)
    return (
      <p role="status" className="py-2 text-muted">
        Starting the clone…
      </p>
    );
  return (
    <div className="flex flex-col gap-3 py-2">
      <CloneItem job={job} className="rounded-card bg-fill p-3" onAgain={onAgain}>
        <Button
          size="small"
          onClick={() => {
            source.dismissClone(job.id);
            onEnded();
          }}
        >
          Back
        </Button>
      </CloneItem>
      <ComingTo address={job.url} />
      {job.state === "running" && (
        <p className="text-small text-muted">
          You can close this window. The clone goes on, and the project is chosen for a new session
          when it is done.
        </p>
      )}
    </div>
  );
}
