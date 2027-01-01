import { useEffect, useState } from "react";
import { sizeText } from "../composer";
import { useGitHubSignIn } from "../github";
import { ready, unknownClone, useClones, useConnection, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { cx } from "../ui/classes";
import { phases } from "./CloneProgress";
import { type Incoming, updateIncoming, finishRetry, decideTrust } from "./incoming";
import { beginClone, sameClone } from "./followed-clones";
import { useOffersRepositories } from "./new-folder";
import { TrustStep } from "./TrustStep";
import { repositoryAddress } from "@whaleshark/protocol";

export function CloneStrip({ item, focus }: { item: Incoming; focus: () => void }) {
  const source = useSource();
  const snapshot = useClones();
  const online = ready(useConnection());
  const live = online && snapshot.current && snapshot.target === item.target;
  const serverChooses = useOffersRepositories();
  const signIn = useGitHubSignIn();
  const { job, changed, waiting, starting } = item;
  const [stalled, setStalled] = useState<number>();
  const [details, setDetails] = useState(false);
  const [ask, setAsk] = useState(true);
  const running = !job || job.state === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setStalled(changed), Math.max(0, changed + 10000 - Date.now()));
    return () => clearTimeout(timer);
  }, [changed, running]);
  const stop = snapshot.stops.get(item.id);
  const address = job && repositoryAddress(job.url);
  async function retry() {
    if (!live || !job || item.retrying) return;
    updateIncoming(item, { retrying: true, failure: undefined });
    const result = await beginClone(source, sameClone(job, serverChooses), false, true);
    finishRetry(item, result, source);
    if (result.ok) {
      setDetails(false);
      focus();
    }
  }
  const progress =
    job?.state === "running"
      ? [
          phases[job.phase],
          job.percent !== null && job.percent + "%",
          job.received !== null && sizeText(job.received),
          job.bytesPerSecond != null && sizeText(job.bytesPerSecond) + "/s",
        ]
          .filter(Boolean)
          .join(" · ")
      : "Connecting";
  const failure = job?.state === "failed";
  const cancelled = job?.state === "cancelled";
  return (
    <div
      data-clone-strip=""
      className={cx(
        "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 text-small wrap-anywhere",
        failure || item.unknown ? "text-error" : cancelled ? "text-appr-badge-fg" : "text-muted",
      )}
    >
      <span
        role={failure || item.unknown ? "alert" : "status"}
        className={cx("min-w-0 flex-1 basis-48", failure && "truncate")}
      >
        {item.unknown
          ? unknownClone
          : failure
            ? job.message
            : cancelled
              ? "Cloning stopped. You can try again."
              : starting
                ? "Starting the session"
                : item.trust
                  ? "Choose whether to trust this folder."
                  : running
                    ? progress
                    : "Waiting for the folder…"}
        {live && running && !item.unknown && stalled === changed && " · No progress"}
      </span>
      {!live && (
        <span>
          {!online
            ? "Disconnected"
            : (snapshot.failure?.message ?? "Refreshing clone information…")}
        </span>
      )}
      {waiting && !starting && (
        <>
          <span>Will send when cloning finishes.</span>
          <Button
            size="small"
            onClick={() => {
              updateIncoming(item, { waiting: undefined });
              focus();
            }}
          >
            Edit
          </Button>
        </>
      )}
      {running && !item.unknown && (
        <Button
          size="small"
          disabled={!live || stop === "waiting"}
          onClick={() => void source.cancelClone(item.id)}
        >
          Cancel
        </Button>
      )}
      {stop && stop !== "waiting" && <span role="alert">{stop.message}</span>}
      {item.failure && <span role="alert">{item.failure}</span>}
      {failure && (
        <>
          <Button size="small" onClick={() => setDetails(true)}>
            Details
          </Button>
          <Dialog open={details} onOpenChange={setDetails} title="Clone details">
            <pre className="max-h-80 overflow-auto wrap-anywhere whitespace-pre-wrap">
              {job.gitDetails ?? job.message}
            </pre>
          </Dialog>
          {job.code === "authentication_failed" &&
            address &&
            "gitHub" in address &&
            address.gitHub &&
            signIn && (
              <Button
                size="small"
                disabled={!live || item.retrying}
                onClick={() => signIn(() => void retry())}
              >
                Sign in to GitHub
              </Button>
            )}
        </>
      )}
      {(failure || cancelled) && (
        <Button size="small" disabled={!live || item.retrying} onClick={() => void retry()}>
          Try again
        </Button>
      )}
      {item.trust && (
        <>
          <Button size="small" onClick={() => setAsk(true)}>
            Review folder
          </Button>
          <Dialog title="Trust this folder?" open={ask} onOpenChange={setAsk}>
            <TrustStep project={item.trust} onDecided={() => decideTrust(item)} />
          </Dialog>
        </>
      )}
    </div>
  );
}
