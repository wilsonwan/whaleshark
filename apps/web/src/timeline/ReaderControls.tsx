import { SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { MenuCheckboxItem, MenuChoice, MenuSeparator, MenuSubmenu } from "../ui/Menu";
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

export function ReaderItems({ mode, reasoning, update }: ReturnType<typeof useReader>) {
  return (
    <MenuSubmenu label="Conversation display" icon={<SlidersHorizontal />}>
      <MenuChoice
        label="Conversation display"
        options={modes}
        value={mode}
        onChange={(mode) => update({ mode })}
      />
      <MenuSeparator />
      <MenuCheckboxItem
        checked={reasoning}
        disabled={mode === "Minimal"}
        onCheckedChange={(reasoning) => update({ reasoning })}
      >
        Expand reasoning
      </MenuCheckboxItem>
    </MenuSubmenu>
  );
}
