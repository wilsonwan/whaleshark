import { useEffect, useRef, useState } from "react";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { useNoticeMachine } from "../machines/context";
import { nameInSentence } from "../machines/sentence";
import type { Clone } from "../sessions/clones";
import { useClones, useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { entryPath } from "../sessions/project-actions";
import { SettingsGroup } from "../settings/SettingsGroup";
import { openAddProject, reviewClone } from "../shell/overlays";
import { Button } from "../ui/Button";

export function useMachineName() {
  const connection = useConnection();
  const fallback = useNoticeMachine(connection.source === "server" ? connection.state : undefined);
  const source = useSource();
  return (
    useSourceState()?.machines.find((row) => row.id === source.machineId)?.name ?? fallback.name
  );
}

const phases = {
  connecting: "Connecting",
  counting: "Counting objects",
  compressing: "Compressing objects",
  receiving: "Receiving objects",
  resolving: "Resolving deltas",
  "checking-out": "Checking out files",
};

function stateText(job: Clone) {
  switch (job.state) {
    case "running":
      return "Running";
    case "failed":
      return "Failed";
    case "cancelled":
      return "The clone was stopped.";
    case "done":
      return "Done";
  }
}

function Progress({ job }: { job: Clone }) {
  const { phase, percent, received, state } = job;
  const [shown, setShown] = useState({ phase, percent, received });
  const last = useRef(Date.now());
  useEffect(() => {
    if (
      state !== "running" ||
      (shown.phase === phase && shown.percent === percent && shown.received === received)
    )
      return;
    const update = () => {
      last.current = Date.now();
      setShown({ phase, percent, received });
    };
    const remaining = last.current + 250 - Date.now();
    if (remaining <= 0) return update();
    const timer = setTimeout(update, remaining);
    return () => clearTimeout(timer);
  }, [phase, percent, received, state, shown]);
  const progress = state === "running" ? shown : job;
  return (
    <div role="status" aria-live="polite">
      {stateText(job)} · {phases[progress.phase]}
      {progress.percent !== null && ` · ${progress.percent}%`}
      {progress.received !== null && ` · ${progress.received} bytes`}
      <progress
        className="block w-full"
        aria-label="Clone progress"
        max={100}
        value={progress.percent ?? undefined}
      />
      {state === "failed" && (
        <p className="text-error">
          <PathText text={job.message} />
        </p>
      )}
    </div>
  );
}

export function CloneNotice() {
  const source = useSource();
  const connection = useConnection();
  const { current, failure } = useClones();
  if (source.forMachine && !ready(connection))
    return <p role="status">Disconnected. Clone information may be out of date.</p>;
  if (failure?.code === "unknown_method")
    return <p role="alert">Update the server on this machine to use cloning.</p>;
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

export function CloneRow({
  job,
  following,
  onAdd,
}: {
  job: Clone;
  following?: boolean;
  onAdd: () => void;
}) {
  const source = useSource();
  const snapshot = useClones();
  const machine = useMachineName();
  const live = ready(useConnection()) && snapshot.current;
  const destination = entryPath(job.parent, job.name);
  const stop = snapshot.stops.get(job.id);
  return (
    <section
      aria-label={`Clone into ${plainText(destination)} on ${plainText(machine)}`}
      className="flex flex-col gap-2 p-3 text-small wrap-anywhere"
    >
      <p>
        <PathText text={machine} /> · <PathText text={job.url} />
      </p>
      <p className="font-code whitespace-pre-wrap">
        <PathText text={destination} />
      </p>
      <Progress job={job} />
      {stop && stop !== "waiting" && (
        <p role="alert">
          <PathText text={stop.message} />
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {job.state === "running" && (
          <Button
            disabled={!live || stop === "waiting"}
            onClick={() => void source.cancelClone(job.id)}
          >
            Stop clone
          </Button>
        )}
        {job.state === "failed" && (
          <>
            {!following && (
              <Button disabled={!live} onClick={() => reviewClone(job, source)}>
                Try again
              </Button>
            )}
            <Button disabled={!live} onClick={onAdd}>
              Add existing folder…
            </Button>
          </>
        )}
        {!following && job.state !== "running" && (
          <Button onClick={() => source.dismissClone(job.id)}>Dismiss</Button>
        )}
      </div>
    </section>
  );
}

export function Clones() {
  const { clones, dismissed, current } = useClones();
  const source = useSource();
  const name = useMachineName();
  const machine = source.machineId ? nameInSentence({ id: source.machineId, name }) : name;
  const visible = clones.filter((job) => !dismissed.has(job.id));
  if (current && !visible.length) return null;
  return (
    <SettingsGroup title={source.forMachine ? "Clones on " + machine : "Clones"}>
      <CloneNotice />
      {visible.map((job) => (
        <CloneRow
          key={job.id}
          job={job}
          onAdd={() => openAddProject("projects", source.machineId)}
        />
      ))}
    </SettingsGroup>
  );
}
