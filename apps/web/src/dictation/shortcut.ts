import { eventKey } from "../commands/shortcuts";
import { readSavedSetting } from "../saved-settings/store";

interface Control {
  toggle: () => void;
  press: () => void;
}

let mounted: Control | undefined;

export const canDictate = () => !!mounted;
export const toggleDictation = () => mounted?.toggle();
export const pressDictation = () => mounted?.press();

export interface HeldShortcut {
  mode: "auto" | "hold";
  since: number;
  running: boolean;
}

export function registerDictation(
  held: { current: HeldShortcut | undefined },
  start: () => void,
  listening: () => boolean,
  finish: () => void,
  cancel: () => void,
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
  mounted = { press, toggle };
  window.addEventListener("keyup", keyUp, true);
  window.addEventListener("blur", release);
  window.addEventListener("keydown", escape);
  return () => {
    mounted = undefined;
    window.removeEventListener("keyup", keyUp, true);
    window.removeEventListener("blur", release);
    window.removeEventListener("keydown", escape);
  };
}
