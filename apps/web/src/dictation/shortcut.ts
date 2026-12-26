import { eventKey, type KeyEventLike } from "../commands/shortcuts";
import { readSavedSetting } from "../saved-settings/store";

/** Where the shortcut goes: to the field with the focus, else the one on the page, else what still listens. */
type Rank = "focused" | "page" | "away";

interface Control {
  start: () => void;
  listening: () => boolean;
  finish: () => void;
  rank: Rank;
}

const mounted: Control[] = [];
const ranks: readonly Rank[] = ["focused", "page", "away"];

function current() {
  for (const rank of ranks) {
    const control = mounted.findLast((entry) => entry.rank === rank);
    if (control) return control;
  }
  return undefined;
}

function toggle(control: Control) {
  if (control.listening()) control.finish();
  else control.start();
}

let stopHolding: (() => void) | undefined;

function hold(control: Control, pressed: KeyEventLike) {
  const mode = readSavedSetting("dictation.shortcut");
  if (mode === "toggle") return toggle(control);
  stopHolding?.();
  const running = control.listening();
  const since = Date.now();
  function release() {
    stopHolding?.();
    if (running || mode === "hold" || Date.now() - since >= 300) control.finish();
  }
  function keyUp(event: KeyboardEvent) {
    if (
      (pressed.ctrlKey && event.key === "Control") ||
      (pressed.shiftKey && event.key === "Shift") ||
      (pressed.altKey && event.key === "Alt") ||
      (pressed.code && pressed.code === event.code) ||
      eventKey(event) === eventKey(pressed)
    )
      release();
  }
  window.addEventListener("keyup", keyUp, true);
  window.addEventListener("blur", release);
  stopHolding = () => {
    stopHolding = undefined;
    window.removeEventListener("keyup", keyUp, true);
    window.removeEventListener("blur", release);
  };
  if (!running) control.start();
}

export const canDictate = () => mounted.length > 0;

export function toggleDictation() {
  const control = current();
  if (control) toggle(control);
}

export function pressDictation(event: KeyEventLike) {
  const control = current();
  if (control) hold(control, event);
}

/**
  Lets the shortcut reach a field, or a dictation whose field is away. A shortcut held down
  finishes what it started, also once the field is gone. Returns what ends it.
*/
export function registerDictation(control: Control) {
  mounted.push(control);
  return () => {
    const at = mounted.indexOf(control);
    if (at >= 0) mounted.splice(at, 1);
  };
}
