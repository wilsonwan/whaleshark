import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { entryPath, newProjectsFolder } from "@whaleshark/protocol";
import { PathText } from "../git";
import { useMachineName } from "../machines";
import { checkFolderName, ready, useConnection, useSource, type Failure } from "../sessions";
import { newMachine, selectTarget } from "../new-session";
import { closeAddProject, getOverlays, showAddedProject } from "../shell";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { openSession } from "./open-session";

function reason(failure: Failure, name: string, place: string) {
  return failure.code === "already_exists"
    ? `There is already something named ${name} in ${place}. Choose another name.`
    : failure.message;
}

/** Makes a folder for a new project from a name alone. What was typed stays while it is hidden. */
export function NewFolderForm({
  active,
  field,
  lock,
  onTyped,
  browser,
}: {
  active: boolean;
  field: RefObject<HTMLInputElement | null>;
  lock: (busy: boolean) => void;
  onTyped: () => void;
  browser: (
    parent: string | undefined,
    pick: (path?: string) => void,
    focus: RefObject<HTMLButtonElement | null>,
  ) => ReactNode;
}) {
  const source = useSource();
  const live = ready(useConnection());
  const machine = useMachineName() ?? "this connection";
  const [opening] = useState(getOverlays().addOpening);
  const id = useId();
  const change = useRef<HTMLButtonElement>(null);
  const [text, setText] = useState("");
  const [parent, setParent] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [making, setMaking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const place = parent ?? newProjectsFolder;
  const checked = checkFolderName(text);
  const problem = failure ?? (text.trim() === "" ? null : checked.problem);

  useLayoutEffect(() => lock(making || choosing), [lock, making, choosing]);
  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (active && !wasActive.current) field.current?.focus();
    wasActive.current = active;
  }, [active, field]);

  async function make() {
    const { name } = checked;
    if (name === null || !live || making) return;
    const { target } = source.getClones();
    setMaking(true);
    setFailure(null);
    const outcome = await source.createProject({ name, parent });
    setMaking(false);
    if (
      target !== source.getClones().target ||
      getOverlays().addProject === null ||
      opening !== getOverlays().addOpening
    )
      return;
    if (outcome.ok) {
      const { id: project } = outcome.value;
      if (getOverlays().addProject === "elsewhere") return openSession(project, source.machineId);
      selectTarget(source.machineId ?? newMachine(), project);
      showAddedProject(project, source);
    } else setFailure(reason(outcome.failure, name, place));
  }

  function submitOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void make();
  }

  if (!active) return null;
  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-small font-medium">
          Name of your project
        </label>
        <Input
          ref={field}
          id={id}
          autoComplete="off"
          spellCheck={false}
          disabled={making}
          value={text}
          aria-invalid={problem !== null}
          aria-describedby={problem === null ? `${id}-place` : `${id}-problem`}
          onChange={(event) => {
            setText(event.currentTarget.value);
            setFailure(null);
            onTyped();
          }}
          onKeyDown={submitOnEnter}
        />
        <p id={`${id}-problem`} role="alert" className="text-small text-error empty:hidden">
          {problem !== null && <PathText text={problem} />}
        </p>
      </div>
      <div className="flex items-center gap-3">
        <p id={`${id}-place`} className="min-w-0 flex-1 text-small text-muted">
          Makes an empty folder on <PathText text={machine} />:{" "}
          <span className="font-code whitespace-pre-wrap">
            <PathText text={checked.name === null ? place : entryPath(place, checked.name)} />
          </span>
        </p>
        <Button
          ref={change}
          aria-label="Change where the folder goes"
          disabled={!live || making}
          onClick={() => setChoosing(true)}
        >
          Change…
        </Button>
      </div>
      <div className="flex justify-end gap-2">
        <Button disabled={making} onClick={closeAddProject}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!live || making || checked.name === null}
          onClick={() => void make()}
        >
          Make folder
        </Button>
      </div>
      {choosing &&
        browser(
          parent,
          (path) => {
            if (path !== undefined) {
              setParent(path);
              setFailure(null);
              onTyped();
            }
            setChoosing(false);
          },
          change,
        )}
    </div>
  );
}
