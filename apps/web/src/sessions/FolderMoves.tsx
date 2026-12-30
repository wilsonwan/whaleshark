import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { movedPin, type useFolderArrangement } from "../folder-pins";
import { useSavedSetting } from "../saved-settings";
import type { ListEntry } from "./arrangement";

export interface FolderMove {
  drag: HTMLAttributes<HTMLLIElement>;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

interface Insertion {
  group: string;
  after: boolean;
}

function lowerHalf(event: DragEvent<HTMLLIElement>) {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY >= top + height / 2;
}

export function useFolderMoves(
  folders: string[],
  { order, pinned, move }: ReturnType<typeof useFolderArrangement>,
  automatic: () => readonly string[],
) {
  const [pins, setPins] = useSavedSetting("sidebar.pinnedFolders");
  const pinsOnly = order === null;
  const visible = order ? folders : folders.filter((id) => pinned.ranks.has(id));
  const positions = new Map(visible.map((group, index) => [group, index]));
  const [dragged, drag] = useState<{ group: string; pinsOnly: boolean } | null>(null);
  const [line, indicate] = useState<Insertion | null>(null);
  const focus = useRef<HTMLButtonElement | null>(null);
  const clear = () => {
    drag(null);
    indicate(null);
  };
  useEffect(() => {
    if (dragged === null) return;
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        clear();
      }
    };
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("drop", clear);
    window.addEventListener("dragend", clear);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("drop", clear);
      window.removeEventListener("dragend", clear);
    };
  }, [dragged]);
  useLayoutEffect(() => {
    const button = focus.current;
    if (button) {
      focus.current = null;
      button.focus({ preventScroll: true });
      button.scrollIntoView?.({ block: "nearest" });
    }
  });

  function moveTo(from: number, to: number) {
    if (from < 0 || from === to || to < 0 || to >= visible.length) return false;
    if (order) return move(visible, from, to, automatic);
    setPins(movedPin(pins, pinned.keys.get(visible[from]!)!, pinned.keys.get(visible[to]!)![0]!));
    return true;
  }

  function heading(group: string): FolderMove | undefined {
    const index = positions.get(group);
    if (index === undefined) return;
    return {
      onKeyDown(event) {
        if (
          !event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          (event.key !== "ArrowUp" && event.key !== "ArrowDown")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (moveTo(index, index + (event.key === "ArrowUp" ? -1 : 1)))
          focus.current = event.currentTarget;
      },
      drag: {
        draggable: true,
        onDragStart(event) {
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          drag({ group, pinsOnly });
          indicate(null);
        },
        onDragOver(event) {
          if (!dragged || dragged.pinsOnly !== pinsOnly) return;
          event.preventDefault();
          if (!order) return;
          const after = lowerHalf(event);
          if (line?.group !== group || line.after !== after) indicate({ group, after });
        },
        onDragLeave(event) {
          if (
            line?.group === group &&
            (!(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget))
          )
            indicate(null);
        },
        onDrop(event) {
          if (!dragged || dragged.pinsOnly !== pinsOnly) return;
          event.preventDefault();
          const from = positions.get(dragged.group);
          if (from === undefined) return;
          const after = line?.group === group ? line.after : lowerHalf(event);
          const slot = index + Number(after);
          const to = order ? slot - Number(from < slot) : index;
          moveTo(from, to);
          clear();
        },
      },
    };
  }

  function withLine(items: ReactElement[], entries: readonly ListEntry[]) {
    if (line && order && positions.has(line.group)) {
      const at = line.after
        ? entries.findLastIndex((entry) => entry.group === line.group) + 1
        : entries.findIndex((entry) => entry.group === line.group);
      items.splice(
        at,
        0,
        <li
          key="folder-insertion"
          aria-hidden="true"
          data-folder-insertion
          className="pointer-events-none relative z-10 -mx-(--sidebar-inset) h-0 [&:first-child+li]:mt-0"
        >
          <span className="absolute inset-x-0 h-[2px] bg-accent" />
        </li>,
      );
    }
    return items;
  }
  return { heading, withLine };
}
