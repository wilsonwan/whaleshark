import { eventKey } from "../commands/shortcuts";
import { readSavedSetting } from "../saved-settings/store";

interface Control {
  toggle: () => void;
  press: () => void;
  focused: boolean;
}

const mounted: Control[] = [];
const current = () => mounted.findLast((control) => control.focused) ?? mounted.at(-1);

export const canDictate = () => mounted.length > 0;
export const toggleDictation = () => current()?.toggle();
export const pressDictation = () => current()?.press();

export interface HeldShortcut {
  mode: "auto" | "hold";
  since: number;
  running: boolean;
}

/**
  Lets the shortcut reach a field. One registered as `focused` comes before the others, for as
  long as it is registered. Returns what ends it.
*/
export function registerDictation(
  held: { current: HeldShortcut | undefined },
  start: () => void,
  listening: () => boolean,
  finish: () => void,
  cancel: () => void,
  focused = false,
) {
  const toggle = () => (listening() ? finish() : start());
  function press() {
    const mode = readSavedSetting("dictation.shortcut");
    if (mode === "toggle") return toggle();
    const running = listening();
    held.current = { mode, since: Date.now(), running };
    if (!running) start();
  }
  function release() {
    if (!held.current) return;
    const { mode, since, running } = held.current;
    held.current = undefined;
    if (running || mode === "hold" || Date.now() - since >= 300) finish();
  }
  function keyUp(event: KeyboardEvent) {
    if (event.key === "Control" || event.key === "Shift" || eventKey(event) === "d") release();
  }
  function escape(event: KeyboardEvent) {
    if (event.key === "Escape" && !event.defaultPrevented) cancel();
  }
  const control = { press, toggle, focused };
  mounted.push(control);
  window.addEventListener("keyup", keyUp, true);
  window.addEventListener("blur", release);
  window.addEventListener("keydown", escape);
  return () => {
    mounted.splice(mounted.indexOf(control), 1);
    window.removeEventListener("keyup", keyUp, true);
    window.removeEventListener("blur", release);
    window.removeEventListener("keydown", escape);
  };
}
