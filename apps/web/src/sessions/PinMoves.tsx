import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { ownKept, readSavedSetting } from "../saved-settings";
import { MenuItem } from "../ui/Menu";
import type { ListEntry } from "./arrangement";
import type { SessionSource } from "./data";
import { liveFamily, targetOf, type ListTarget } from "./list-actions";
import { moving, sectionOf, type Session } from "./model";
import { ownerOf } from "./owner";
import { fitsPinOrder, pinSetting, type sessionPins } from "./session-pins";

type Pins = ReturnType<typeof sessionPins>;
type Place = { id: string; after: boolean };

function lowerHalf(event: DragEvent) {
  const { top, height } = event.currentTarget.getBoundingClientRect();
  return event.clientY >= top + height / 2;
}

export function usePinMoves(
  source: SessionSource,
  pins: Pins,
  entries: readonly ListEntry[],
  pin: (target: ListTarget) => Promise<boolean | undefined>,
  rowElement: (id: string) => HTMLElement | null,
  undo: readonly ListTarget[],
) {
  const rows = new Map<string, ListTarget>();
  const groups = new Map<string, Session[]>();
  const peers = new Map<string, Session[]>();
  for (const entry of entries) {
    if (entry.kind !== "row" || entry.line.depth !== 0) continue;
    const row = entry.line.row;
    if (!row || row.parent || moving(row) || !pins.identity(row)) continue;
    rows.set(row.id, targetOf(source, row));
    if (row.pinnedAt === null) continue;
    const group = groups.get(entry.group) ?? [];
    group.push(row);
    groups.set(entry.group, group);
    peers.set(row.id, group);
  }

  const [drag, setDrag] = useState<{ from: ListTarget; targets: typeof rows; original: Pins }>();
  const [line, setLine] = useState<Place>();
  const [failure, setFailure] = useState("");
  const focus = useRef<string | null>(null);
  const latest = useRef({ rows, pins });
  latest.current = { rows, pins };
  useLayoutEffect(() => {
    if (focus.current === null) return;
    const row = rowElement(focus.current);
    focus.current = null;
    row?.focus();
    row?.scrollIntoView?.({ block: "nearest" });
  });
  function clear() {
    setDrag(undefined);
    setLine(undefined);
  }
  useEffect(() => {
    if (!drag) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      clear();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("drop", clear);
    window.addEventListener("blur", clear);
    window.addEventListener("dragend", clear);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("drop", clear);
      window.removeEventListener("blur", clear);
      window.removeEventListener("dragend", clear);
    };
  }, [drag]);

  function live(target: ListTarget, pinned = false) {
    const tree = liveFamily(source, target);
    const row = tree?.directory.get(target.id);
    const before = target.session;
    if (
      !tree ||
      !row ||
      !latest.current.rows.has(row.id) ||
      ownerOf(row, tree) ||
      moving(row) ||
      row.startedBy !== before.startedBy ||
      sectionOf(row, Date.now()) !== sectionOf(before, Date.now()) ||
      (pinned ? row.pinnedAt === null : row.pinnedAt !== before.pinnedAt) ||
      latest.current.pins.identity(row) !== pins.identity(before)
    )
      return;
    return row;
  }

  function refresh(from: ListTarget, to: ListTarget | undefined) {
    setFailure("The list changed. Check the pins and try again.");
    from.source.reloadDirectory?.();
    if (to && to.source !== from.source) to.source.reloadDirectory?.();
  }

  async function place(from: ListTarget, to: ListTarget | undefined, after: boolean) {
    setFailure("");
    if (!live(from) || (to && !live(to))) return refresh(from, to);
    const fresh = from.session.pinnedAt === null;
    const group = to && peers.get(to.id);
    const visible =
      group && (!peers.has(from.id) || peers.get(from.id) === group)
        ? group
        : [...peers.keys()].map((id) => rows.get(id)!.session);
    const tooLarge = "The pinned list is too large to save this order.";
    const restore = undo.map((target) => target.session);
    if (fresh) {
      const minimum = pins.move(
        { ...from.session, pinnedAt: 0 },
        visible,
        to?.session,
        after,
        restore,
      );
      if (minimum && !fitsPinOrder(minimum)) {
        setFailure(tooLarge);
        return;
      }
      if (!(await pin(from))) return;
    }
    const row = live(from, fresh);
    const target = to && live(to);
    if (!row || (to && !target) || readSavedSetting(pinSetting) !== pins.saved)
      return refresh(from, to);
    const order = pins.move(row, visible, target, after, restore);
    if (!order) return;
    if (!fitsPinOrder(order)) {
      setFailure(tooLarge);
      return;
    }
    focus.current = row.id;
    if (!ownKept.tryChange(pinSetting, order)) {
      focus.current = null;
      setFailure("Could not save the pin order. Check the space on this device.");
    }
  }

  function directions(id: string) {
    const group = peers.get(id);
    if (!group) return;
    const at = group.findIndex((row) => row.id === id);
    return (step: number) => {
      const other = group[at + step];
      if (other) return () => void place(rows.get(id)!, rows.get(other.id), step > 0);
    };
  }
  function menu(id: string, busy: boolean) {
    const move = directions(id);
    if (!move) return;
    const up = move(-1);
    const down = move(1);
    return (
      <>
        <MenuItem disabled={busy || !up} icon={<ArrowUp />} onClick={() => up?.()}>
          Move up
        </MenuItem>
        <MenuItem disabled={busy || !down} icon={<ArrowDown />} onClick={() => down?.()}>
          Move down
        </MenuItem>
      </>
    );
  }
  function destination(id: string) {
    if (!drag || (id && (!peers.has(id) || drag.targets.get(id)?.session.pinnedAt == null))) return;
    const { from, targets } = drag;
    return {
      onDragOver(event: DragEvent) {
        event.preventDefault();
        const after = lowerHalf(event);
        if (line?.id !== id || line.after !== after) setLine({ id, after });
      },
      onDragLeave(event: DragEvent) {
        if (!(
          event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
        ))
          setLine(undefined);
      },
      onDrop(event: DragEvent) {
        event.preventDefault();
        clear();
        const target = targets.get(id);
        if (
          drag.original.saved !== pins.saved ||
          drag.original.identity(from.session) !== pins.identity(from.session) ||
          (target && drag.original.identity(target.session) !== pins.identity(target.session))
        )
          return refresh(from, target);
        void place(from, target, lowerHalf(event));
      },
    };
  }
  return {
    menu,
    directions,
    failure,
    canDrag: (id: string) => rows.has(id),
    start(id: string, event: DragEvent) {
      const from = rows.get(id);
      if (!from) return;
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData?.("application/x-session-pin", id);
        event.dataTransfer.setDragImage?.(event.currentTarget, 18, 12);
      }
      setDrag({ from, targets: rows, original: pins });
    },
    destination,
    line,
    first: drag && peers.size === 0 && drag.from.session.pinnedAt === null,
    pinning: drag?.from.session.pinnedAt === null,
  };
}
