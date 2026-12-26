import { type MouseEvent, type ReactNode } from "react";
import { cx } from "../ui/classes";

export interface Pin {
  id: number;
  number: number;
  x: number;
  y: number;
  isChosen: boolean;
}

const percent = (share: number) => `${share * 100}%`;

/** Something to mark, with the marks on it. `children` is drawn at its own size. */
export function MarkedPicture({
  pins,
  onMark,
  onPoint,
  onChoose,
  box,
  className,
  children,
}: {
  pins: readonly Pin[];
  onPoint?: (place: { x: number; y: number } | null) => void;
  onMark: (place: { x: number; y: number }) => void;
  onChoose: (id: number) => void;
  /** Stands beside the chosen mark. */
  box: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const chosen = pins.find(({ isChosen }) => isChosen);
  function placeOf(event: MouseEvent<HTMLButtonElement>) {
    const place = event.currentTarget.getBoundingClientRect();
    const isKey = (event.type === "click" && event.detail === 0) || !place.width || !place.height;
    return {
      x: isKey ? 0.5 : (event.clientX - place.left) / place.width,
      y: isKey ? 0.5 : (event.clientY - place.top) / place.height,
    };
  }
  return (
    <div className={cx("relative", className)}>
      {children}
      <button
        type="button"
        aria-label="Mark a place"
        onClick={(event) => onMark(placeOf(event))}
        onMouseMove={(event) => onPoint?.(placeOf(event))}
        onMouseLeave={() => onPoint?.(null)}
        className="absolute inset-0 cursor-crosshair rounded-row"
      />
      {pins.map(({ id, number, x, y, isChosen }) => (
        <button
          key={id}
          type="button"
          aria-label={`Note ${number}`}
          aria-pressed={isChosen}
          onClick={() => onChoose(id)}
          style={{ left: percent(x), top: percent(y) }}
          className={cx(
            "absolute flex size-6 -translate-y-full items-center justify-center rounded-full rounded-bl-none bg-mark text-small font-semibold text-mark-fg shadow-float",
            isChosen && "z-10 outline-2 outline-offset-2 outline-mark",
          )}
        >
          {number}
        </button>
      ))}
      {chosen && (
        <div
          key={chosen.id}
          style={{
            left: `clamp(0px, ${percent(chosen.x)} - 1rem, max(0px, 100% - 20rem))`,
            ...(chosen.y < 0.6
              ? { top: `calc(${percent(chosen.y)} + 0.5rem)` }
              : { bottom: `calc(${percent(1 - chosen.y)} + 2.25rem)` }),
          }}
          className="floating-layer absolute z-20 w-80 max-w-full rounded-card p-2"
        >
          {box}
        </div>
      )}
    </div>
  );
}
