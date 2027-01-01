import { noFolderFeature } from "@whaleshark/protocol";
import { useCallback, useEffect, useState, type DragEvent, type HTMLAttributes } from "react";
import type { SessionSource } from "./data";
import type { JoinedProject } from "./joined";
import type { Session } from "./model";
import { canMoveFolder, waitForAgent } from "./SessionFeedback";
import { pickFolder } from "./FolderPicker";

type Drag = HTMLAttributes<HTMLLIElement>;
export function useSessionDrag(root: SessionSource) {
  const [drag, setDrag] = useState<{ session: Session; origin: HTMLElement }>();
  const [over, outline] = useState<string>();
  function clear() {
    setDrag(undefined);
    outline(undefined);
  }
  useEffect(() => {
    if (!drag) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") clear();
    };
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
    };
  }, [drag]);
  const start = useCallback((event: DragEvent<HTMLLIElement>, session: Session) => {
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      const card = event.currentTarget.querySelector("[data-session-drag]");
      if (card) event.dataTransfer.setDragImage?.(card, 12, 12);
    }
    setDrag({ session, origin: event.currentTarget });
  }, []);
  function row(session: Session) {
    const source = root.forMachine?.(session.machine) ?? root;
    if (canMoveFolder(session, source) && !waitForAgent(session)) return start;
  }
  function heading(entry?: JoinedProject): Drag | undefined {
    if (!drag) return;
    const { session, origin } = drag;
    const source = root.forMachine?.(session.machine) ?? root;
    const state = source.getState();
    const live = state?.sessions.find((item) => item.id === session.id);
    if (
      !live ||
      live.project !== session.project ||
      waitForAgent(live) ||
      !canMoveFolder(live, source)
    )
      return;
    const matches = entry?.projects.filter((row) => row.machine === session.machine);
    const folder = matches?.[0];
    if (
      entry &&
      (matches?.length !== 1 ||
        !folder ||
        folder.archived ||
        folder.folderMissing ||
        folder.withoutFolder ||
        folder.id === session.project)
    )
      return;
    if (!entry && state?.projects.find((row) => row.id === session.project)?.withoutFolder) return;
    const first = folder?.id ?? noFolderFeature;
    return {
      style:
        over === first ? { outline: "2px solid var(--accent)", outlineOffset: "-2px" } : undefined,
      onDragOver(event) {
        if (event.dataTransfer?.types?.includes("Files")) return;
        event.preventDefault();
        outline(first);
      },
      onDragLeave(event) {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          outline(undefined);
      },
      onDrop(event) {
        if (event.dataTransfer?.types?.includes("Files")) return;
        event.preventDefault();
        clear();
        pickFolder({
          session: live,
          source,
          first,
          focus: () => origin.querySelector<HTMLElement>("[data-row-id]"),
        });
      },
    };
  }
  return { row, heading };
}
