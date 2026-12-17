import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useMachinesStore } from "../machines/context";
import { composerOf, focusComposer } from "../composer/focus";
import { useDraft } from "../composer/drafts";
import { PathText } from "../git/PathText";
import { hasHiddenCharacters } from "../git/paths";
import { showView } from "../history/history";
import { ready as connected } from "../sessions/merged-source";
import { chooseTarget } from "../new-session/start";
import { memoryFor, newSessionKey, remember, useMemory } from "../new-session/memory";
import { checkClone, unknownClone, type Clone, type CloneInput } from "../sessions/clones";
import { useClones, useConnection, useSource, useSourceState } from "../sessions/data";
import type { Failure } from "../sessions/project-actions";
import {
  closeAddProject,
  closeForNewSession,
  getOverlays,
  showAddedProject,
} from "../shell/overlays";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Input } from "../ui/Input";
import { useMachineName } from "../machines/name";
import { CloneNotice, CloneRow } from "./Clones";

function fieldOf(code?: string) {
  switch (code) {
    case "invalid_url":
      return "url";
    case "already_exists":
      return "name";
    case "not_found":
    case "not_a_folder":
    case "permission_denied":
    case "not_allowed":
      return "parent";
    default:
      return "form";
  }
}

function Problem({ id, message }: { id: string; message?: string | null }) {
  return message ? (
    <p id={id} role="alert" className="text-small text-error wrap-anywhere">
      <PathText text={message} />
    </p>
  ) : null;
}

function openSession(project: string, machine?: string) {
  if (machine) chooseTarget(machine, project);
  else remember({ project });
  showView({ kind: "new" });
  closeForNewSession(() => composerOf(newSessionKey));
  focusComposer(newSessionKey);
}

export function CloneForm({
  active,
  review,
  home,
  homeFailure,
  field,
  lock,
  existing,
  browser,
}: {
  active: boolean;
  review?: CloneInput;
  home: string | null;
  homeFailure: string | null;
  field: RefObject<HTMLInputElement | null>;
  lock: (busy: boolean) => void;
  existing: () => void;
  browser: (
    parent: string | undefined,
    pick: (path?: string) => void,
    focus: RefObject<HTMLButtonElement | null>,
  ) => ReactNode;
}) {
  const source = useSource();
  const connection = useConnection();
  const sample = useMachinesStore()?.sample;
  const machine = useMachineName() ?? "this connection";
  const directory = useSourceState();
  const snapshot = useClones();
  const current = useMemory();
  const memory = source.machineId ? memoryFor(source.machineId) : current;
  const { draft } = useDraft(newSessionKey);
  const [opening] = useState(getOverlays().addOpening);
  const id = useId();
  const browse = useRef<HTMLButtonElement>(null);
  const [choosing, setChoosing] = useState(false);
  const [url, setUrl] = useState(review?.url ?? "");
  const [edited, setEdited] = useState(review?.name);
  const [picked, setPicked] = useState(review?.parent);
  const [session, setSession] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [starting, setStarting] = useState(false);
  const sending = useRef(false);
  const [follow, setFollow] = useState<{
    id: string;
    revision: number;
    ended?: Exclude<Clone, { state: "running" }>;
  }>();
  const job = follow?.ended ?? snapshot.clones.find((item) => item.id === follow?.id);
  if (follow && !follow.ended) {
    if (job && job.state !== "running") setFollow({ ...follow, ended: job });
    else if (!job && snapshot.current && snapshot.revision > follow.revision) {
      setFollow(undefined);
      setFailure({ message: unknownClone });
    }
  }
  const busy = starting || (!!follow && (!job || job.state === "running" || job.state === "done"));
  const parent = picked ?? home ?? "";
  const validation = checkClone({ url, parent, name: edited });
  const { name } = validation;
  const error = (place: string) =>
    fieldOf(failure?.code) === place ? failure?.message : undefined;
  const urlError = error("url") ?? (url ? validation.urlError : null);
  const nameError =
    error("name") ?? (edited !== undefined || !validation.urlError ? validation.nameError : null);
  const destinationError = error("parent") ?? (parent ? validation.parentError : homeFailure);
  const live = connected(connection);
  const ready = live && snapshot.current && !!validation.input && !busy;
  const project =
    job?.state === "done" && snapshot.current && live
      ? directory?.projects.find((item) => item.id === job.project)
      : undefined;
  const confirm =
    session && project && memory.project !== project.id && (memory.draft !== "" || draft.occupied);
  useLayoutEffect(() => lock(busy || choosing), [lock, busy, choosing]);
  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (active && !wasActive.current) field.current?.focus();
    wasActive.current = active;
  }, [active, field]);
  useEffect(() => {
    if (
      !active ||
      !project ||
      confirm ||
      getOverlays().addProject === null ||
      opening !== getOverlays().addOpening ||
      !connected(source.getConnection()) ||
      snapshot.target !== source.getClones().target
    )
      return;
    if (session) openSession(project.id, source.machineId);
    else showAddedProject(project.id, source);
  }, [active, project, confirm, session, source, snapshot.target, opening]);

  function edit() {
    setFailure(undefined);
    setFollow(undefined);
  }

  async function start() {
    if (
      !ready ||
      !validation.input ||
      sending.current ||
      snapshot.target !== source.getClones().target
    )
      return;
    sending.current = true;
    setStarting(true);
    edit();
    const result = await source.startClone(validation.input);
    sending.current = false;
    setStarting(false);
    if (result.ok) setFollow({ id: result.value, revision: source.getClones().revision });
    else setFailure(result.failure);
  }

  function paste(event: ClipboardEvent<HTMLInputElement>, update: (value: string) => void) {
    const text = event.clipboardData.getData("text");
    if (!/[\r\n]/.test(text)) return;
    event.preventDefault();
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    edit();
    update(value.slice(0, selectionStart ?? 0) + text + value.slice(selectionEnd ?? value.length));
  }

  function submitOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void start();
  }

  if (!active) return null;
  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      <CloneNotice />
      <p className="text-small text-muted">
        Git uses the existing access on <PathText text={machine} />, without prompts, hooks or
        submodules.
      </p>
      {(sample || connection.source === "sample") && (
        <p className="text-small text-muted">
          Try host:demo for success, host:restricted for an access failure, host:failed-add for a
          checkout to add by hand or host:wait to stop a clone.
        </p>
      )}
      <label htmlFor={id}>Repository URL</label>
      <Input
        ref={field}
        id={id}
        mono
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        value={url}
        onPaste={(event) => paste(event, setUrl)}
        aria-describedby={urlError ? id + "-url" : undefined}
        aria-invalid={!!urlError}
        onChange={(event) => {
          edit();
          setUrl(event.currentTarget.value);
        }}
        onKeyDown={submitOnEnter}
      />
      {(hasHiddenCharacters(url) || /[\r\n]/.test(url)) && (
        <p>
          <PathText text={url} />
        </p>
      )}
      <Problem id={id + "-url"} message={urlError} />
      <label htmlFor={id + "-folder"}>Folder name</label>
      <Input
        id={id + "-folder"}
        mono
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        value={name}
        onPaste={(event) => paste(event, setEdited)}
        aria-describedby={nameError ? id + "-name" : undefined}
        aria-invalid={!!nameError}
        onChange={(event) => {
          edit();
          setEdited(event.currentTarget.value);
        }}
        onKeyDown={submitOnEnter}
      />
      <Problem id={id + "-name"} message={nameError} />
      <div className="flex items-center gap-2">
        <span>Clone into</span>
        <span className="min-w-0 flex-1 font-code whitespace-pre-wrap">
          <PathText text={parent || (homeFailure ? "Choose a folder" : "Loading…")} />
        </span>
        <Button
          ref={browse}
          aria-label="Browse for the folder to clone into"
          disabled={!live || busy}
          aria-describedby={destinationError ? id + "-parent" : undefined}
          onClick={() => setChoosing(true)}
        >
          Browse
        </Button>
      </div>
      {parent && (
        <p className="font-code whitespace-pre-wrap">
          <PathText text={machine} /> · <PathText text={validation.destination} />
        </p>
      )}
      <Problem id={id + "-parent"} message={destinationError} />
      <p className="text-small text-muted">Choose a writable parent folder and an unused name.</p>
      <Checkbox
        checked={session}
        disabled={busy}
        onCheckedChange={setSession}
        aria-label="Start a session after cloning"
        label="Start a session after cloning"
        description="Opens New session without sending a message. Closing this dialog leaves the clone running and skips this step."
      />
      <Problem id={id + "-form"} message={error("form")} />
      {(starting || (follow && !job)) && <p role="status">Starting clone…</p>}
      {job && <CloneRow key={job.id} job={job} following onAdd={existing} />}
      {confirm && (
        <div role="alert" className="flex flex-col gap-2">
          <p>
            New session already has a draft or attachments. Keep them and change the project to{" "}
            <PathText text={project.name} />?
          </p>
          <div className="flex gap-2">
            <Button onClick={() => showAddedProject(project.id, source)}>
              Keep current project
            </Button>
            <Button onClick={() => openSession(project.id, source.machineId)}>
              Change project
            </Button>
          </div>
        </div>
      )}
      <div className="flex justify-end gap-2">
        {!busy && <Button onClick={closeAddProject}>Cancel</Button>}
        {!busy && (
          <Button variant="primary" disabled={!ready} onClick={() => void start()}>
            Clone
          </Button>
        )}
      </div>
      {choosing &&
        browser(
          parent || undefined,
          (path) => {
            if (path !== undefined) {
              edit();
              setPicked(path);
            }
            setChoosing(false);
          },
          browse,
        )}
    </div>
  );
}
