import { useLayoutEffect } from "react";
import { allCommands, overlap, recordedKeys, refusal, sameKeys, type WithKeys } from "../commands";
import { recordingButton, recordingMark } from "./ShortcutRow";

export const tooMany = "Too many shortcuts were changed. Reset one of them first.";

interface Recording {
  command: WithKeys;
  name: string;
  at: number;
  stop: () => void;
  change: (keys: string | null) => void;
  fail: (message: string) => void;
}

export function useRecordShortcut(recording?: Recording) {
  const id = recording?.command.id;
  useLayoutEffect(() => {
    if (id !== undefined) recordingButton()?.focus();
  }, [id, recording?.at]);

  useLayoutEffect(() => {
    if (!recording) return;
    const { command, name, at, stop, change, fail } = recording;
    const { id, normalShortcut, shortcuts } = command;
    const current = shortcuts[at];
    const inUse = allCommands().flatMap((other) => (overlap(id, other.id) ? other.shortcuts : []));
    if (normalShortcut) inUse.push(normalShortcut);
    function record(event: KeyboardEvent) {
      if (!document.activeElement?.hasAttribute(recordingMark)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") return stop();
      const keys = recordedKeys(event, inUse);
      if (!keys) return;
      if (keys === "Backspace") return change(null);
      if (current && sameKeys(current, keys)) return stop();
      const failure =
        refusal(keys, event) ??
        (shortcuts.some((own) => sameKeys(own, keys)) && name + " has " + keys + " already.");
      if (failure) fail(failure);
      else change(keys);
    }
    window.addEventListener("keydown", record, true);
    return () => window.removeEventListener("keydown", record, true);
  });
}
