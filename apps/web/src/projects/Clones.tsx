import { repositoryAddress } from "@whaleshark/protocol";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { sizeText } from "../composer";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { useGitHubSignIn } from "../github";
import { inSentence, useMachineName } from "../machines/name";
import {
  entryPath,
  ready,
  SourceProvider,
  type Clone,
  type Failure,
  type SessionSource,
  useClones,
  useConnection,
  useSource,
  useSourceState,
} from "../sessions";
import { SettingsGroup } from "../settings/SettingsGroup";
import { openAddProject } from "../shell";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Progress } from "../ui/Progress";
import {
  beginClone,
  finishClone,
  noteRunning,
  sameClone,
  useFollowedClones,
} from "./followed-clones";
import { useOffersRepositories } from "./new-folder";
import { TooOld } from "../connection";

const phases = {
  connecting: "Connecting",
  counting: "Preparing",
  compressing: "Preparing",
  receiving: "Downloading",
  resolving: "Unpacking",
  "checking-out": "Writing the files",
};

/** The repository as a person reads it. */
function cloneLabel(url: string) {
  const address = repositoryAddress(url);
  return address && "label" in address ? address.label : url;
}

function onGitHub(url: string) {
  const address = repositoryAddress(url);
  return address !== null && "gitHub" in address && address.gitHub !== null;
}

function CloneProgress({ job }: { job: Extract<Clone, { state: "running" }> }) {
  const { phase, percent, received } = job;
  const [shown, setShown] = useState({ phase, percent, received });
  const last = useRef(Date.now());
  useEffect(() => {
    if (shown.phase === phase && shown.percent === percent && shown.received === received) return;
    const update = () => {
      last.current = Date.now();
      setShown({ phase, percent, received });
    };
    const remaining = last.current + 250 - Date.now();
    if (remaining <= 0) return update();
    const timer = setTimeout(update, remaining);
    return () => clearTimeout(timer);
  }, [phase, percent, received, shown]);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex flex-wrap gap-x-2 text-muted">
        <span role="status">{phases[shown.phase]}</span>
        <span>
          {[
            shown.percent !== null && `${shown.percent}%`,
            shown.received !== null && sizeText(shown.received),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </p>
      <Progress aria-label="Clone progress" value={shown.percent} />
    </div>
  );
}

export function CloneNotice() {
  const source = useSource();
  const connection = useConnection();
  const { current, failure } = useClones();
  const machine = inSentence(useMachineName() ?? "this connection");
  if (source.forMachine && !ready(connection))
    return <p role="status">Disconnected. Clone information may be out of date.</p>;
  if (failure?.code === "unknown_method")
    return (
      <div role="alert">
        <TooOld updated={source.retryClones}>The server on {machine} is too old to clone.</TooOld>
      </div>
    );
  if (failure)
    return (
      <div role="alert" className="wrap-anywhere">
        <PathText text={failure.message} /> <Button onClick={source.retryClones}>Retry</Button>
      </div>
    );
  if (connection.source === "server" && connection.state.state !== "connected")
    return <p role="status">Disconnected. Clone information may be out of date.</p>;
  if (!current) return <p role="status">Refreshing clone information…</p>;
  if (connection.source === "server" && !connection.live)
    return <p role="status">Waiting for the project list…</p>;
  return null;
}

/** One clone that runs or failed: how far it is or why it stopped, and what a person can do. */
export function CloneItem({
  job,
  className,
  onAgain,
  children,
}: {
  job: Clone;
  className?: string;
  /** Called with the clone that "Try again" began. The failed one is dismissed. */
  onAgain?: (id: string) => void;
  /** More to do about a failed clone. */
  children?: ReactNode;
}) {
  const source = useSource();
  const snapshot = useClones();
  const machine = useMachineName() ?? "this connection";
  const live = ready(useConnection()) && snapshot.current;
  const serverChooses = useOffersRepositories();
  const signIn = useGitHubSignIn();
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<Failure | null>(null);
  const stop = snapshot.stops.get(job.id);
  const label = cloneLabel(job.url);
  const problem = refusal ?? (stop && stop !== "waiting" ? stop : null);
  const signsIn =
    job.state === "failed" && job.code === "authentication_failed" && onGitHub(job.url) && signIn;

  async function again() {
    setStarting(true);
    setRefusal(null);
    const begun = await beginClone(source, sameClone(job, serverChooses));
    setStarting(false);
    if (!begun.ok) return setRefusal(begun.failure);
    source.dismissClone(job.id);
    onAgain?.(begun.value);
  }

  return (
    <section
      aria-label={`Clone of ${plainText(label)}`}
      className={cx("flex flex-col gap-2 text-small wrap-anywhere", className)}
    >
      <div className="flex flex-col">
        <p className="font-medium">
          <PathText text={label} />
        </p>
        <p className="text-muted">
          {source.forMachine && (
            <>
              <PathText text={machine} /> ·{" "}
            </>
          )}
          <span className="font-code whitespace-pre-wrap">
            <PathText text={entryPath(job.parent, job.name)} />
          </span>
        </p>
      </div>
      {job.state === "running" && <CloneProgress job={job} />}
      {job.state === "failed" && (
        <p role="alert" className="text-error">
          <PathText text={job.message} />
        </p>
      )}
      {problem && (
        <p role="alert" className="text-error">
          <PathText text={problem.message} />
        </p>
      )}
      <div className="flex flex-wrap gap-1.5 empty:hidden">
        {job.state === "running" && (
          <Button
            size="small"
            disabled={!live || stop === "waiting"}
            onClick={() => void source.cancelClone(job.id)}
          >
            Cancel
          </Button>
        )}
        {job.state === "failed" && (
          <>
            {signsIn && (
              <Button
                size="small"
                variant="primary"
                disabled={!live || starting}
                onClick={() => signsIn(() => void again())}
              >
                Sign in to GitHub
              </Button>
            )}
            <Button size="small" disabled={!live || starting} onClick={() => void again()}>
              Try again
            </Button>
            {children}
          </>
        )}
      </div>
    </section>
  );
}

/** What of the clones of the source's computer a person still has to know. */
function useOpenClones() {
  const { clones, dismissed } = useClones();
  return clones.filter(
    (job) => job.state === "running" || (job.state === "failed" && !dismissed.has(job.id)),
  );
}

function DismissClone({ job }: { job: Clone }) {
  const source = useSource();
  return (
    <Button size="small" onClick={() => source.dismissClone(job.id)}>
      Dismiss
    </Button>
  );
}

/** The clones in the settings, also those that failed before the app was opened. */
export function Clones() {
  const { current } = useClones();
  const source = useSource();
  const machine = inSentence(useMachineName() ?? "this connection");
  const open = useOpenClones();
  if (current && !open.length) return null;
  return (
    <SettingsGroup title={source.forMachine ? "Clones on " + machine : "Clones"}>
      <CloneNotice />
      {open.map((job) => (
        <CloneItem key={job.id} job={job} className="p-3">
          <Button
            size="small"
            onClick={() => openAddProject("projects", source.machineId, "existing")}
          >
            Add existing folder…
          </Button>
          <DismissClone job={job} />
        </CloneItem>
      ))}
    </SettingsGroup>
  );
}

/** The clones that run, and those that failed while the app was open, on the source's computer. */
export function CloneNotices({ className }: { className?: string }) {
  const { seen } = useFollowedClones();
  const open = useOpenClones().filter((job) => job.state === "running" || seen.has(job.id));
  return open.map((job) => (
    <CloneItem key={job.id} job={job} className={cx("rounded-card bg-fill p-3", className)}>
      <DismissClone job={job} />
    </CloneItem>
  ));
}

function useEachComputer(): readonly SessionSource[] {
  const source = useSource();
  const state = useSourceState();
  return source.forMachine
    ? (state?.machines.map((machine) => source.forMachine!(machine.id)) ?? [])
    : [source];
}

export function AllCloneNotices({ className }: { className?: string }) {
  return useEachComputer().map((source) => (
    <SourceProvider key={source.routeKey ?? source.machineId ?? "only"} source={source}>
      <CloneNotices className={className} />
    </SourceProvider>
  ));
}

function FollowClones() {
  const source = useSource();
  const { clones, current } = useClones();
  const { started } = useFollowedClones();
  const projects = useSourceState()?.projects;
  useEffect(() => {
    noteRunning(clones);
    if (!current) return;
    for (const job of clones)
      if (
        job.state === "done" &&
        started.has(job.id) &&
        projects?.some(({ id }) => id === job.project)
      )
        finishClone(job.id, job.project, source);
  }, [source, clones, current, started, projects]);
  return null;
}

/** Chooses the project of a clone asked for here once it is there, wherever the person is. */
export function CloneFollower() {
  return useEachComputer().map((source) => (
    <SourceProvider key={source.routeKey ?? source.machineId ?? "only"} source={source}>
      <FollowClones />
    </SourceProvider>
  ));
}
