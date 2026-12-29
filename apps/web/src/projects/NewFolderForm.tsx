import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { entryPath } from "@whaleshark/protocol";
import { PathText } from "../git";
import { useMachineName } from "../machines";
import { checkFolderName, ready, useConnection, type MadeProject } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { useMakesFolder } from "./make-folder";
import { useOffersFirstCommit } from "./new-folder";

/** Makes a folder for a new project from a name alone. */
export function NewFolderForm({
  usual,
  onMade,
  onBack,
  browser,
}: {
  /** The folder it goes into, unless the person chooses another. */
  usual: string;
  onMade: (made: MadeProject) => void;
  onBack: () => void;
  browser: (
    parent: string | undefined,
    pick: (path?: string) => void,
    focus: RefObject<HTMLButtonElement | null>,
  ) => ReactNode;
}) {
  const live = ready(useConnection());
  const machine = useMachineName() ?? "this connection";
  const id = useId();
  const change = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const isGone = useRef(false);
  const [text, setText] = useState("");
  const [parent, setParent] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [making, setMaking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const place = parent ?? usual;
  const checked = checkFolderName(text);
  const offersCommit = useOffersFirstCommit();
  const folder = useMakesFolder(checked.name, { shown: place, parent });
  const isTaken = folder.name !== checked.name;
  const problem = failure ?? (text.trim() === "" ? null : checked.problem);

  useLayoutEffect(() => {
    isGone.current = false;
    field.current?.focus();
    return () => {
      isGone.current = true;
    };
  }, []);

  async function make() {
    if (checked.name === null || !live || making) return;
    setMaking(true);
    setFailure(null);
    const outcome = await folder.make();
    if (isGone.current) return;
    setMaking(false);
    if (outcome.ok) onMade(outcome.value);
    else setFailure(outcome.failure.message);
  }

  function submitOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void make();
  }

  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-small font-medium">
          Name of the new folder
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
          }}
          onKeyDown={submitOnEnter}
        />
        <p id={`${id}-problem`} role="alert" className="text-small text-error empty:hidden">
          {problem !== null && <PathText text={problem} />}
        </p>
      </div>
      <div className="flex items-center gap-3">
        <div id={`${id}-place`} className="min-w-0 flex-1 text-small text-muted">
          <p>
            {offersCommit ? "Makes a folder with Git and a README" : "Makes an empty folder"} on{" "}
            <PathText text={machine} />:{" "}
            <span className="font-code whitespace-pre-wrap">
              <PathText text={folder.name === null ? place : entryPath(place, folder.name)} />
            </span>
          </p>
          {isTaken && failure === null && (
            <p>
              <PathText text={`${checked.name} is taken, so this one is called ${folder.name}.`} />
            </p>
          )}
        </div>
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
        <Button disabled={making} onClick={onBack}>
          Back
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
            }
            setChoosing(false);
          },
          change,
        )}
    </div>
  );
}
