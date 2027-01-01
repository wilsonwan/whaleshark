import { ChevronDown, ChevronUp, GripHorizontal, ScanEye, X } from "lucide-react";
import { useLayoutEffect, useState, type PointerEvent, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { clamp } from "../ui/size";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function fit({ left, top, width, height }: Box, collapsed: boolean) {
  width = Math.min(window.innerWidth, Math.max(324, width));
  height = Math.min(window.innerHeight, Math.max(280, height));
  return {
    width,
    height,
    left: clamp(left, 0, window.innerWidth - width),
    top: clamp(top, 0, window.innerHeight - (collapsed ? 52 : height)),
  };
}

function initial() {
  const width = Math.min(416, window.innerWidth - 32);
  const height = Math.min(608, window.innerHeight - 32);
  return fit(
    {
      width,
      height,
      left: window.innerWidth - width - 16,
      top: window.innerHeight - height - 16,
    },
    false,
  );
}

export function ThemePanel({
  collapsed,
  collapse,
  inspecting,
  inspect,
  close,
  children,
  footer,
}: {
  collapsed: boolean;
  collapse: () => void;
  inspecting: boolean;
  inspect: () => void;
  close: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const [box, place] = useState(initial);
  useLayoutEffect(() => {
    const resize = () => place((current) => fit(current, collapsed));
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [collapsed]);

  function drag(start: PointerEvent<HTMLElement>, resizing = false) {
    if (start.button !== 0 || (start.target as Element).closest("button")) return;
    start.preventDefault();
    const handle = start.currentTarget;
    handle.setPointerCapture?.(start.pointerId);
    const move = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== start.pointerId) return;
      const dx = event.clientX - start.clientX;
      const dy = event.clientY - start.clientY;
      const right = box.left + box.width;
      const bottom = box.top + box.height;
      const width = clamp(box.width - dx, Math.min(324, right), right);
      const height = clamp(box.height - dy, Math.min(280, bottom), bottom);
      place(
        fit(
          resizing
            ? { left: right - width, top: bottom - height, width, height }
            : { ...box, left: box.left + dx, top: box.top + dy },
          collapsed,
        ),
      );
    };
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", stop);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", stop);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  return (
    <section
      aria-label="Theme editor"
      data-theme-editor=""
      className="floating-layer no-drag fixed z-48 flex flex-col overflow-hidden rounded-dialog border border-line-strong bg-float text-ui text-primary shadow-(--shadow-float)"
      style={{ ...box, height: collapsed ? 52 : box.height }}
    >
      {!collapsed && (
        <div
          title="Resize theme editor"
          className="absolute top-0 left-0 z-1 size-4 cursor-nwse-resize touch-none"
          onPointerDown={(event) => drag(event, true)}
        >
          <span className="absolute top-2 left-2 size-2 rounded-tl border-t-2 border-l-2 border-line-strong" />
        </div>
      )}
      <header
        className="flex h-[50px] shrink-0 cursor-move touch-none items-center gap-1 pr-2 pl-4 select-none"
        onPointerDown={(event) => drag(event)}
      >
        <GripHorizontal aria-hidden className="size-4 shrink-0 text-muted" />
        <h2 className="min-w-0 flex-1 truncate pl-1 font-semibold">Theme editor</h2>
        <Button
          size="small"
          icon={<ScanEye aria-hidden />}
          variant={inspecting ? "primary" : "default"}
          aria-pressed={inspecting}
          onClick={inspect}
        >
          Inspect
        </Button>
        <Button
          size="small"
          variant="quiet"
          className="size-7 px-0!"
          aria-label={collapsed ? "Restore theme editor" : "Collapse theme editor"}
          onClick={collapse}
          icon={collapsed ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
        />
        <Button
          size="small"
          variant="quiet"
          className="size-7 px-0!"
          aria-label="Close theme editor"
          onClick={close}
          icon={<X aria-hidden />}
        />
      </header>
      {!collapsed && (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-y border-line p-4">
            {children}
          </div>
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 py-3">
            {footer}
          </footer>
        </>
      )}
    </section>
  );
}
