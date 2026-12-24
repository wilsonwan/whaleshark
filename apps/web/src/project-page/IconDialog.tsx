import { letterIcon } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { projectLetter } from "../projects";
import {
  type IconChoice,
  type JoinedProject,
  type Outcome,
  type Project,
  useSource,
} from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useChooseAll } from "./StartRows";

const choiceClass =
  "grid size-16 place-items-center rounded-card outline-offset-2 hover:bg-hover aria-pressed:bg-accent-soft";

/** Lets a person choose among the pictures in the project and its letter. A choice closes it. */
export function IconDialog({
  entry,
  project,
  onClose,
}: {
  entry: JoinedProject;
  project: Project;
  onClose: () => void;
}) {
  const source = useSource();
  const chooseAll = useChooseAll(entry);
  const [listed, setListed] = useState<Outcome<readonly IconChoice[]>>();
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let isShown = true;
    void source.listProjectIcons(project.id).then((icons) => {
      if (isShown) setListed(icons);
    });
    return () => {
      isShown = false;
    };
  }, [source, project.id, attempt]);
  const icons = listed?.ok ? listed.value : [];
  const found = icons[0]?.path;
  const inUse = icons.some(({ path }) => path === project.icon) ? project.icon : found;
  const choose = async (path: string) => {
    const icon = path === found ? null : path;
    const outcome = await chooseAll({ icon });
    if (outcome.ok) onClose();
    else setFailure(outcome.failure.message);
  };
  return (
    <Dialog title="Change icon" open onOpenChange={(open) => !open && onClose()}>
      {!listed ? (
        <p role="status" className="text-muted">
          Looking for pictures in the project…
        </p>
      ) : !listed.ok ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-error wrap-anywhere">
            {listed.failure.message}
          </p>
          <Button
            onClick={() => {
              setListed(undefined);
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : icons.length === 0 ? (
        <p>
          There is no picture in the project. Add one, for example logo.png or favicon.svg, to
          choose it here.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {icons.map(({ path, url }) => (
            <button
              key={path}
              type="button"
              aria-label={path}
              title={path}
              aria-pressed={project.icon !== letterIcon && path === inUse}
              className={choiceClass}
              onClick={() => void choose(path)}
            >
              <img alt="" src={url} draggable={false} className="size-10 object-contain" />
            </button>
          ))}
          <button
            type="button"
            aria-label="The first letter"
            title="The first letter"
            aria-pressed={project.icon === letterIcon}
            className={choiceClass}
            onClick={() => void choose(letterIcon)}
          >
            <span
              aria-hidden
              className="grid size-10 place-items-center rounded-mark border border-line-strong text-heading text-muted"
            >
              {projectLetter(entry.name)}
            </span>
          </button>
        </div>
      )}
      {failure !== null && (
        <p role="alert" className="pt-2 text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
    </Dialog>
  );
}
