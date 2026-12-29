import { useRef } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { AnchoredPopover } from "../ui/Popover";
import type { Project } from "./acts";
import { LookFields } from "./LookFields";

export type LayerKind = "look" | "archive";

/** What an entry of the menu opens over the page. */
export function ProjectLayer({
  kind,
  project,
  anchor,
  opener,
  onArchive,
  onClose,
}: {
  kind: LayerKind;
  project: Project;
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
