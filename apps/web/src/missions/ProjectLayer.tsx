import type { Mission } from "@whaleshark/protocol";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SourceProvider } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { AnchoredPopover } from "../ui/Popover";
import type { Project } from "./acts";
import { EditMission } from "./EditMission";
import { LookFields } from "./LookFields";

export type LayerKind = "look" | "change" | "archive";

/** What an entry of the menu opens over the page. */
export function ProjectLayer({
  kind,
  project,
  anchor,
  opener,
  addsContext,
  onArchive,
  onClose,
}: {
  kind: LayerKind;
  project: Project;
  /** Opens the menu of what can be added to the context with the change of the project. */
  addsContext?: boolean;
  /** Where the popover for the look stands. */
  anchor: () => Element | null;
  /** What gets the focus back. */
  opener: () => HTMLElement | null;
  onArchive: () => void;
  onClose: () => void;
}) {
  const finalFocus = () => opener() ?? true;
  switch (kind) {
    case "look":
      return (
        <AnchoredPopover
          label="Icon and colour"
          anchor={anchor}
          finalFocus={finalFocus}
          onClose={onClose}
        >
          <LookFields store={project.store} row={project} />
        </AnchoredPopover>
      );
    case "change":
      return (
        <ChangeProject
          project={project}
          addsContext={addsContext}
          finalFocus={finalFocus}
          onClose={onClose}
        />
      );
    case "archive":
      return (
        <ArchiveQuestion
          title={project.data.title}
          finalFocus={finalFocus}
          onArchive={onArchive}
          onClose={onClose}
        />
      );
  }
}

type FinalFocus = () => HTMLElement | true;

function ChangeProject({
  project: { id, store, source, machine, data },
  addsContext,
  finalFocus,
  onClose,
}: {
  project: Project;
  addsContext: boolean | undefined;
  finalFocus: FinalFocus;
  onClose: () => void;
}) {
  useSyncExternalStore(store.subscribe, () => store.known(id) ?? store.failure(id));
  useEffect(() => store.follow(id), [store, id]);
  const [mission, begin] = useState<Mission>();
  const known = store.known(id)?.mission;
  if (!mission && known && known.updatedAt >= data.updatedAt) begin(known);
  const failure = store.failure(id);
  if (mission)
    return (
      <SourceProvider source={source.forMachine?.(machine) ?? source}>
        <EditMission
          store={store}
          mission={mission}
          addsContext={addsContext}
          finalFocus={finalFocus}
          onClose={onClose}
        />
      </SourceProvider>
    );
  return (
    <Dialog
      open
      size="large"
      title="Change the project"
      finalFocus={finalFocus}
      onOpenChange={(next) => !next && onClose()}
    >
      {failure ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          {failure}
          <Button size="small" onClick={() => store.retry(id)}>
            Try again
          </Button>
        </div>
      ) : (
        <p role="status" className="text-muted">
          Reading the project…
        </p>
      )}
    </Dialog>
  );
}

export function ArchiveQuestion({
  title,
  finalFocus,
  onArchive,
  onClose,
}: {
  title: string;
  finalFocus: FinalFocus;
  onArchive: () => void;
  onClose: () => void;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      title={`Archive “${title}”?`}
      initialFocus={confirm}
      finalFocus={finalFocus}
      onOpenChange={(next) => !next && onClose()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            ref={confirm}
            variant="primary"
            onClick={() => {
              onArchive();
              onClose();
            }}
          >
            Archive
          </Button>
        </>
      }
    >
      <ul className="flex list-disc flex-col gap-1.5 pl-5">
        <li>
          Its sessions stop and are archived with it. An answer in progress is cut off, and does not
          go on by itself.
        </li>
        <li>Its automations do not run.</li>
        <li>Nothing is deleted. You can bring it back from the list of projects.</li>
      </ul>
    </Dialog>
  );
}
