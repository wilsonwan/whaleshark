import { Popover } from "@base-ui/react/popover";
import { SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { modes, type Mode } from "./reader";

interface Preferences {
  mode: Mode;
  reasoning: boolean;
}
function read(key: string): Preferences {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved && typeof saved === "object" && "mode" in saved) {
      const mode = modes.find((value) => value === saved.mode);
      if (mode) return { mode, reasoning: "reasoning" in saved && saved.reasoning === true };
    }
  } catch {
    return { mode: "Balanced", reasoning: false };
  }
  return { mode: "Balanced", reasoning: false };
}

export function useReader(session: string) {
  const key = "whaleshark.reader." + session;
  const [prefs, set] = useState(() => read(key));
  function update(patch: Partial<Preferences>) {
    const next = { ...prefs, ...patch };
    set(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return;
    }
  }
  return { ...prefs, update };
}

export function ReaderControls({ mode, reasoning, update }: ReturnType<typeof useReader>) {
  return (
    <Popover.Root>
      <Popover.Trigger
        title="Conversation display"
        aria-label="Conversation display"
        className="absolute top-2 right-4 z-10 rounded-md border border-line bg-surface p-1.5 text-muted hover:bg-hover hover:text-primary"
      >
        <SlidersHorizontal className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end" className="z-50">
          <Popover.Popup
            aria-label="Conversation display"
            className="floating-layer rounded-xl p-2 text-small"
          >
            <div className="flex rounded-lg bg-surface p-0.5">
              {modes.map((option) => (
                <button
                  type="button"
                  key={option}
                  aria-pressed={mode === option}
                  onClick={() => update({ mode: option })}
                  className="rounded-md px-3 py-1.5 text-muted hover:text-primary aria-pressed:bg-hover aria-pressed:text-primary"
                >
                  {option}
                </button>
              ))}
            </div>
            <label className="mt-2 flex items-center gap-2 px-2 py-1 text-muted">
              <input
                type="checkbox"
                checked={reasoning}
                disabled={mode === "Minimal"}
                onChange={(event) => update({ reasoning: event.target.checked })}
              />
              Expand reasoning
            </label>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
