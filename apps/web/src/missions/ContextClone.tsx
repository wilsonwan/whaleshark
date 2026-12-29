import { X } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { asksForTrust, CloneItem, TrustStep, useOffersProjectPlaces } from "../projects";
import { FieldError } from "../schedules";
import { type Clone, unknownClone, useClones, useSource } from "../sessions";
import { GitHubMark } from "../ui/GitHubMark";
import { IconButton } from "../ui/IconButton";

/** A repository that a form waits for. */
export interface PendingClone {
  id: string;
  label: string;
  /** The revision of the clones when it began. A later one without it means it is gone. */
  since: number;
  /** Its folder, once that is there and only waits for the word whether to trust it. */
  arrived?: string;
}

/** The row of a repository until its folder joins the form. */
export function ContextClone({
  clone,
  error,
  onChange,
  onFolder,
  onRemove,
}: {
  clone: PendingClone;
  error: string | undefined;
  onChange: (next: PendingClone) => void;
  onFolder: (project: string) => void;
  onRemove: () => void;
}) {
  const source = useSource();
  const { clones, current, revision } = useClones();
  const offersPlaces = useOffersProjectPlaces();
  const [failed, setFailed] = useState<Clone>();
  const found = clones.find(({ id }) => id === clone.id);
  if (found?.state === "failed" && found !== failed) setFailed(found);
  const job = found ?? (failed?.id === clone.id ? failed : undefined);
  const project = clone.arrived === undefined && job?.state === "done" ? job.project : null;
  const isCancelled = job?.state === "cancelled";
  const isUnknown = !job && current && revision > clone.since;

  const settle = useEffectEvent((folder: string, asks: boolean) =>
    asks ? onChange({ ...clone, arrived: folder }) : onFolder(folder),
  );
  useEffect(() => {
    if (project === null) return;
    let isCurrent = true;
    void asksForTrust(source, project, offersPlaces).then((asks) => {
      if (isCurrent) settle(project, asks);
    });
    return () => {
      isCurrent = false;
    };
  }, [source, project, offersPlaces]);
  const remove = useEffectEvent(onRemove);
  useEffect(() => {
    if (isCancelled) remove();
  }, [isCancelled]);

  return (
    <li
      aria-label={clone.label}
      className="flex min-w-0 flex-col gap-1.5 rounded-row bg-fill p-2.5"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {clone.arrived !== undefined ? (
          <div className="flex min-w-0 flex-1 flex-col gap-2 text-small">
            <h3 className="font-medium wrap-anywhere">Trust {clone.label}?</h3>
            <TrustStep project={clone.arrived} onDecided={() => onFolder(clone.arrived!)} />
          </div>
        ) : job && !isCancelled ? (
          <CloneItem
            job={job}
            className="min-w-0 flex-1"
            onAgain={(id) =>
              onChange({ id, label: clone.label, since: source.getClones().revision })
            }
          />
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2.5 text-small">
            <GitHubMark />
            <p role={isUnknown ? "alert" : "status"} className="min-w-0 wrap-anywhere">
              {isUnknown ? `${clone.label}: ${unknownClone}` : `Starting to clone ${clone.label}…`}
            </p>
          </div>
        )}
        <IconButton
          data-field="clones"
          label={`Take out ${clone.label}`}
          icon={<X />}
          onClick={onRemove}
        />
      </div>
      <FieldError error={error} />
    </li>
  );
}
