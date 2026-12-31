import { useId, useLayoutEffect, useState } from "react";
import { clamp } from "../ui/size";
import { inspectColour, labels, visibleUses, type ColourRole } from "./colour-roles";

export function Inspector({ pick }: { pick: (role: ColourRole) => void }) {
  const [target, point] = useState<{ box: DOMRect; label: string; x: number; y: number }>();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.inspectTheme = "";
    function handle(event: MouseEvent) {
      const element = event.target;
      if (!(element instanceof Element) || element.closest("[data-theme-editor]")) {
        point(undefined);
        return;
      }
      const role = inspectColour(element, event.clientX, event.clientY);
      if (event.type !== "pointermove" && event.type !== "mousemove") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type === "click" && role) {
          pick(role);
          return;
        }
      }
      point({
        box: element.getBoundingClientRect(),
        label: role ? labels[role] : "No editable colour here",
        x: clamp(event.clientX + 14, 8, window.innerWidth - 214),
        y: clamp(event.clientY + 18, 8, window.innerHeight - 52),
      });
    }
    const events = [
      "pointermove",
      "mousemove",
      "pointerdown",
      "pointerup",
      "mousedown",
      "mouseup",
      "click",
      "auxclick",
      "contextmenu",
      "dblclick",
    ] as const;
    for (const name of events) window.addEventListener(name, handle, true);
    return () => {
      delete root.dataset.inspectTheme;
      for (const name of events) window.removeEventListener(name, handle, true);
    };
  }, [pick]);
  return (
    <div data-theme-editor="" className="pointer-events-none fixed inset-0 z-47">
      {target && (
        <div
          className="fixed rounded-row outline-2 -outline-offset-2 outline-accent"
          style={{
            left: target.box.left,
            top: target.box.top,
            width: target.box.width,
            height: target.box.height,
          }}
        />
      )}
      <div
        role="status"
        className="fixed rounded-card border border-line bg-float px-3 py-1.5 text-small font-medium text-primary shadow-(--shadow-float)"
        style={{ left: target?.x ?? 16, top: target?.y ?? 16 }}
      >
        {target?.label ?? "Point at a colour"} · Esc cancels
      </div>
    </div>
  );
}

export function Highlights({ role }: { role: ColourRole }) {
  const id = useId();
  const [areas, show] = useState(() => visibleUses(role));
  useLayoutEffect(() => {
    let frame = 0;
    function update() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        show(visibleUses(role));
      });
    }
    const observer = new MutationObserver((records) => {
      if (
        records.some(
          ({ target }) =>
            !(target instanceof Element ? target : target.parentElement)?.closest(
              "[data-theme-editor]",
            ),
        )
      )
        update();
    });
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      childList: true,
      characterData: true,
    });
    const events = [
      "scroll",
      "resize",
      "transitionend",
      "animationend",
      "pointerover",
      "pointerout",
      "focusin",
      "focusout",
      "load",
    ] as const;
    for (const name of events) window.addEventListener(name, update, true);
    update();
    return () => {
      observer.disconnect();
      for (const name of events) window.removeEventListener(name, update, true);
      cancelAnimationFrame(frame);
    };
  }, [role]);
  return (
    <div data-theme-editor="" className="pointer-events-none fixed inset-0 z-47">
      <svg aria-hidden className="size-full">
        <defs>
          <mask id={id}>
            <rect width="100%" height="100%" fill="white" />
            {areas.map((area, index) => (
              <rect key={index} {...area} fill="black" />
            ))}
          </mask>
        </defs>
        <rect width="100%" height="100%" fill="var(--backdrop)" mask={"url(#" + id + ")"} />
        {areas.map((area, index) => (
          <rect key={index} {...area} rx={4} fill="none" stroke="var(--accent)" strokeWidth={2} />
        ))}
      </svg>
      <div
        role="status"
        className="fixed top-4 left-4 rounded-card border border-line bg-float px-3 py-2 text-small text-primary shadow-(--shadow-float)"
      >
        {labels[role]} · {areas.length} {areas.length === 1 ? "place" : "places"} · Esc clears
      </div>
    </div>
  );
}
