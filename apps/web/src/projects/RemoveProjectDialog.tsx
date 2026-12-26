import { useEffect, useRef, useState } from "react";
import { PathText } from "../git/PathText";
import {
  type JoinedProject,
  type Project,
  projectOn,
  SourceProvider,
  useSource,
} from "../sessions";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Dialog } from "../ui/Dialog";
import { type Computer, useComputers } from "./computers";
import { RemovalReview, type Review, useRemoval } from "./removing";

export function RemoveProjectDialog({
  project,
  onClose,
}: {
  project: Pick<Project, "id" | "name" | "path">;
  onClose: () => void;
}) {
  const { review, remove, retry } = useRemoval(project, onClose);
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = isPending(review);
  return (
    <Dialog
      title={`Remove "${project.name}"?`}
      size="large"
      open
      initialFocus={cancel}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      footer={
        <>
          <Button ref={cancel} disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={review.kind !== "ready" || pending}
            onClick={(event) => {
              if (event.detail <= 1)
                void remove().then((removed) => {
                  if (removed) onClose();
                });
            }}
          >
            {pending ? "Removing…" : "Remove folder"}
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">
        The folder on disk is not changed:{" "}
        <span className="font-code text-code">
          <PathText text={project.path} />
        </span>
      </p>
      <RemovalReview review={review} retry={retry} />
    </Dialog>
  );
}

/** Removes a project from its computer, or asks from which when it is on several. */
export function RemoveJoinedDialog({
  entry,
  onClose,
}: {
  entry: JoinedProject;
  onClose: () => void;
}) {
  const root = useSource();
  const [first] = entry.projects;
  const [original, setOriginal] = useState(entry.projects.length === 1 ? first : undefined);
  if (!original) return <RemoveFromComputers entry={entry} onClose={onClose} />;
  if (
    entry.projects.length !== 1 ||
    first?.machine !== original.machine ||
    first.id !== original.id
  ) {
    setOriginal(undefined);
    return null;
  }
  return (
    <SourceProvider source={root.forMachine?.(first.machine) ?? root}>
      <RemoveProjectDialog project={first} onClose={onClose} />
    </SourceProvider>
  );
}

const isPending = (review: Review | undefined) =>
  review?.kind === "ready" && review.pending === true;

interface Choice {
  review: Review;
  remove: () => Promise<boolean>;
}

function RemoveFromComputers({ entry, onClose }: { entry: JoinedProject; onClose: () => void }) {
  const computers = useComputers().flatMap((computer) => {
    const project = projectOn(entry, computer.id);
    return project ? [{ computer, project }] : [];
  });
  const [chosen, setChosen] = useState<ReadonlyMap<string, Choice>>(new Map());
  const cancel = useRef<HTMLButtonElement>(null);
  const choices = computers.flatMap(({ project }) => chosen.get(project.id) ?? []);
  const pending = choices.some(({ review }) => isPending(review));
  const isAnyLeft = computers.length > 0;
  useEffect(() => {
    if (!isAnyLeft) onClose();
  }, [isAnyLeft, onClose]);
  const choose = (project: string, choice: Choice | null) =>
    setChosen((before) => {
      const after = new Map(before);
      if (choice) after.set(project, choice);
      else after.delete(project);
      return after;
    });
  return (
    <Dialog
      title={`Remove "${entry.name}"?`}
      size="large"
      open
      initialFocus={cancel}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      footer={
        <>
          <Button ref={cancel} disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={
              !choices.length || pending || choices.some(({ review }) => review.kind !== "ready")
            }
            onClick={(event) => {
              if (event.detail <= 1)
                void Promise.all(choices.map(({ remove }) => remove())).then((removed) => {
                  if (removed.every(Boolean)) onClose();
                });
            }}
          >
            {pending ? "Removing…" : "Remove folder"}
          </Button>
        </>
      }
    >
      <p>Choose the computers to remove it from. The folders on disk are not changed.</p>
      <div className="flex flex-col gap-3">
        {computers.map(({ computer, project }) => (
          <SourceProvider key={project.id} source={computer.source}>
            <FromComputer
              computer={computer}
              project={project}
              disabled={pending}
              onChange={(choice) => choose(project.id, choice)}
            />
          </SourceProvider>
        ))}
      </div>
    </Dialog>
  );
}

function FromComputer({
  computer: { name, isReady },
  project,
  disabled,
  onChange,
}: {
  computer: Computer;
  project: Project;
  disabled: boolean;
  onChange: (choice: Choice | null) => void;
}) {
  const [isChosen, setChosen] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <Checkbox
        checked={isChosen && isReady}
        disabled={disabled || !isReady}
        onCheckedChange={(on) => {
          setChosen(on);
          if (!on) onChange(null);
        }}
        label={name}
        description={
          isReady ? (
            <span className="font-code text-code">
              <PathText text={project.path} />
            </span>
          ) : (
            "not connected"
          )
        }
      />
      {isChosen && isReady && (
        <div className="flex flex-col gap-1.5 ps-6">
          <ChosenRemoval project={project} onChange={onChange} />
        </div>
      )}
    </div>
  );
}

function ChosenRemoval({
  project,
  onChange,
}: {
  project: Project;
  onChange: (choice: Choice | null) => void;
}) {
  const { review, remove, retry } = useRemoval(project);
  const latest = useRef({ remove, onChange });
  useEffect(() => {
    latest.current = { remove, onChange };
  });
  useEffect(() => {
    latest.current.onChange({ review, remove: () => latest.current.remove() });
  }, [review]);
  useEffect(() => () => latest.current.onChange(null), []);
  return <RemovalReview review={review} retry={retry} />;
}
