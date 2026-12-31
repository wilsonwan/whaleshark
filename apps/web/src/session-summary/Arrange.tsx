import type { SummaryLayout, SummaryRow, SummarySection } from "@whaleshark/protocol";
import { GripVertical, Grip } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { cx } from "../ui/classes";
import { knownLayout, rowNames, sectionNames, SummaryChoices } from "./Choices";

interface Move {
  section?: SummarySection;
  id: string;
  name: string;
  to: number;
  pointer?: number;
}

function reorder<T extends { id: string }>(all: T[], visible: string[], { id, to }: Move) {
  const order = all.filter((item) => visible.includes(item.id));
  const from = order.findIndex((item) => item.id === id);
  if (from < 0 || to >= order.length) return all;
  order.splice(to, 0, ...order.splice(from, 1));
  let index = 0;
  return all.map((item) => (visible.includes(item.id) ? order[index++]! : item));
}

export function Arrange({
  layout,
  content,
}: {
  layout: SummaryLayout;
  content: Record<SummaryRow, ReactNode>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const focus = useRef<HTMLButtonElement | null>(null);
  const [move, setMove] = useState<Move>();
  const [said, say] = useState("");
  const sections = knownLayout(layout)
    .map((section) => ({
      ...section,
      rows: section.rows.filter((row) => row.shown && Boolean(content[row.id])),
    }))
    .filter((section) => section.rows.length);
  const ids = (section?: SummarySection): string[] =>
    section
      ? (sections.find((s) => s.id === section)?.rows.map((r) => r.id) ?? [])
      : sections.map((s) => s.id);
  const entries = ids(move?.section);
  const from = move ? entries.indexOf(move.id) : -1;

  function finish(drop: boolean) {
    if (!move) return;
    setMove(undefined);
    if (!drop || from < 0 || move.to >= entries.length) {
      say(`${move.name} move cancelled.`);
      return;
    }
    const latest = readSavedSetting("session.summaryLayout");
    if (from !== move.to)
      writeSavedSetting(
        "session.summaryLayout",
        move.section
          ? latest.map((section) =>
              section.id === move.section
                ? { ...section, rows: reorder(section.rows, entries, move) }
                : section,
            )
          : reorder(latest, entries, move),
      );
    say(`${move.name}, position ${move.to + 1} of ${entries.length}.`);
  }
  useLayoutEffect(() => {
    if (move) {
      root.current?.querySelector("[data-summary-drop]")?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (!focus.current) return;
    focus.current.focus({ preventScroll: true });
    focus.current.scrollIntoView?.({ block: "nearest" });
    focus.current = null;
  }, [move]);
  const follow = useEffectEvent((event: PointerEvent) => {
    if (!move || event.pointerId !== move.pointer || !root.current) return;
    const selector = move.section
      ? `[data-summary-section="${move.section}"] > [data-summary-row]`
      : "[data-summary-section]";
    const others = [...root.current.querySelectorAll<HTMLElement>(selector)].filter(
      (_, index) => index !== from,
    );
    const at = others.findIndex((node) => {
      const box = node.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });
    const to = at < 0 ? others.length : at;
    if (to !== move.to) setMove({ ...move, to });
  });
  const end = useEffectEvent((event: PointerEvent) => {
    if (move?.pointer === event.pointerId) finish(event.type === "pointerup");
  });
  const cancel = useEffectEvent(() => finish(false));
  const moving = !!move;
  useEffect(() => {
    if (!moving) return;
    const pointer = (e: PointerEvent) => follow(e);
    const release = (e: PointerEvent) => end(e);
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("pointermove", pointer);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("pointermove", pointer);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [moving]);

  function grip(item: Move, length: number) {
    if (length < 2) return null;
    const active = !!move && move.id === item.id && move.section === item.section;
    const Icon = item.section ? GripVertical : Grip;
    const label = "Move " + item.name + (item.section ? "" : " section");
    const pick = (button: HTMLButtonElement, pointer?: number) => {
      focus.current = button;
      button.focus({ preventScroll: true });
      setMove({ ...item, pointer });
      say(`${item.name} picked up, position ${item.to + 1} of ${length}.`);
    };
    return (
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={active}
        aria-description="Space to pick up or drop, Up and Down to move, Escape to cancel."
        className={cx(
          "absolute z-10 grid h-7 w-3.5 touch-none place-items-center rounded-mark text-muted hover:bg-hover focus-visible:opacity-100",
          item.section
            ? "top-0.5 left-3.5 group-hover/row:opacity-100"
            : "top-1.5 left-0 group-hover/section:opacity-100",
          active ? "cursor-grabbing text-accent" : "cursor-grab opacity-0",
        )}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          pick(e.currentTarget, e.pointerId);
        }}
        onClick={(e) => e.stopPropagation()}
        onBlur={() => {
          if (active && move.pointer === undefined) {
            focus.current = null;
            finish(false);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            if (e.repeat) return;
            if (active) finish(true);
            else pick(e.currentTarget);
          } else if (active && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            e.stopPropagation();
            const to = Math.max(0, Math.min(length - 1, move.to + (e.key === "ArrowUp" ? -1 : 1)));
            setMove({ ...move, to });
            say(`${item.name}, position ${to + 1} of ${length}.`);
          }
        }}
      >
        <Icon aria-hidden className="size-3.5" />
      </button>
    );
  }
  function line(index: number, section?: SummarySection) {
    if (!move || move.section !== section || move.to !== index || from === index) return null;
    return (
      <div
        data-summary-drop=""
        className={cx(
          "pointer-events-none absolute inset-x-0 z-20 h-0.5 bg-accent",
          from < index ? "bottom-0" : "top-0",
        )}
      />
    );
  }
  return (
    <div
      ref={root}
      className={cx(
        "flex flex-col items-stretch [&>[data-summary-section]+[data-summary-section]]:border-t [&>[data-summary-section]]:border-line",
        moving && "select-none",
      )}
    >
      {sections.map((section, index) => (
        <div
          key={section.id}
          data-summary-section={section.id}
          className="group/section relative py-1"
        >
          {line(index)}
          {grip({ id: section.id, name: sectionNames[section.id], to: index }, sections.length)}
          {section.rows.map((row, at) => (
            <div
              key={row.id}
              data-summary-row={row.id}
              className={cx(
                "group/row relative min-w-0",
                section.rows.length > 1 ? "pl-7" : sections.length > 1 && "pl-3.5",
              )}
            >
              {line(at, section.id)}
              {grip(
                { section: section.id, id: row.id, name: rowNames[row.id], to: at },
                section.rows.length,
              )}
              {content[row.id]}
            </div>
          ))}
        </div>
      ))}
      <SummaryChoices empty={!sections.length} />
      <span aria-live="polite" className="sr-only">
        {said}
      </span>
    </div>
  );
}
