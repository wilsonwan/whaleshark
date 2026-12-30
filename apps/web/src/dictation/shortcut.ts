import { eventKey, type KeyEventLike } from "../commands/shortcuts";
import { readSavedSetting, watchSavedSettings } from "../saved-settings/store";
import { currentConversationId } from "../sessions";

/**
  Where the shortcut goes: to the field with the focus, else the one on the page, else what still
  listens. Of several on the page, that of the current conversation comes first.
*/
type Rank = "focused" | "page" | "away";

export interface DictationControl {
  start: () => void;
  listening: () => boolean;
  finish: () => void;
  rank: Rank;
  /** The session whose message box it is. */
  session?: string;
}

const mounted: DictationControl[] = [];
const ranks: readonly Rank[] = ["focused", "page", "away"];

function current() {
  if (!readSavedSetting("dictation.enabled")) return;
  for (const rank of ranks) {
    const ranked = mounted.filter((entry) => entry.rank === rank);
    const session = rank === "page" ? currentConversationId() : null;
    const own =
      session === null ? undefined : ranked.findLast((entry) => entry.session === session);
    const control = own ?? ranked.at(-1);
    if (control) return control;
  }
  return undefined;
}

export function toggleControl(control: DictationControl) {
  if (!readSavedSetting("dictation.enabled")) return;
  if (control.listening()) control.finish();
  else control.start();
}

let stopHolding: (() => void) | undefined;

export function onDictationDisabled(cancel: () => void) {
  return watchSavedSettings(["dictation.enabled"], () => {
    if (!readSavedSetting("dictation.enabled")) cancel();
  });
}

function hold(control: DictationControl, pressed: KeyEventLike) {
  const mode = readSavedSetting("dictation.shortcut");
  if (mode === "toggle") return toggleControl(control);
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
  const unwatch = onDictationDisabled(() => stopHolding?.());
  stopHolding = () => {
    unwatch();
    stopHolding = undefined;
    window.removeEventListener("keyup", keyUp, true);
    window.removeEventListener("blur", release);
  };
  if (!running) control.start();
}

export const canDictate = () => mounted.length > 0 && readSavedSetting("dictation.enabled");

export function toggleDictation() {
  const control = current();
  if (control) toggleControl(control);
}

export function pressDictation(event: KeyEventLike) {
  const control = current();
  if (control) hold(control, event);
}

/**
  Lets the shortcut reach a field, or a dictation whose field is away. A shortcut held down
  finishes what it started, also once the field is gone. Returns what ends it.
*/
export function registerDictation(control: DictationControl) {
  mounted.push(control);
  return () => {
    const at = mounted.indexOf(control);
    if (at >= 0) mounted.splice(at, 1);
  };
}
