import type { DesktopInput, DeviceInput } from "@whaleshark/protocol";
import { eventKey, matchesShortcut } from "../commands";
import { listenToText, placeOf, wheel } from "./input";

const symbols: Record<string, number> = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Escape: 0xff1b,
  Delete: 0xffff,
  Insert: 0xff63,
  Home: 0xff50,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  End: 0xff57,
  Shift: 0xffe1,
  Control: 0xffe3,
  CapsLock: 0xffe5,
  Alt: 0xffe9,
  Meta: 0xffeb,
  AltGraph: 0xfe03,
  ContextMenu: 0xff67,
  NumLock: 0xff7f,
  PrintScreen: 0xff61,
  ScrollLock: 0xff14,
  Pause: 0xff13,
};

function symbolOf({ key, location }: KeyboardEvent) {
  if (/^F([1-9]|1\d|2[0-4])$/.test(key)) return 0xffbd + Number(key.slice(1));
  const named = symbols[key];
  if (named)
    return named + Number(location === 2 && ["Shift", "Control", "Alt", "Meta"].includes(key));
  if (Array.from(key).length !== 1) return;
  const code = key.codePointAt(0)!;
  return code > 255 ? 0x1000000 + code : code;
}

export function listenToDesktop(
  screen: HTMLCanvasElement,
  field: HTMLTextAreaElement,
  act: (input: DesktopInput | DeviceInput) => void,
  leave: () => void,
) {
  const listening = new screen.ownerDocument.defaultView!.AbortController();
  const { signal } = listening;
  const keys = new Map<string, number>();
  const pasteModifier = /Mac/.test(screen.ownerDocument.defaultView!.navigator.platform)
    ? "metaKey"
    : "ctrlKey";
  const suspended = new Map<string, number>();
  let buttons = 0;
  let place = { x: 0, y: 0 };
  const key = (keysym: number, down: boolean) => act({ type: "keysym", keysym, down });
  const restoreModifiers = (event: MouseEvent | KeyboardEvent, id?: string) => {
    for (const [code, modifier] of suspended) {
      if (code === id || !event[pasteModifier]) continue;
      keys.set(code, modifier);
      key(modifier, true);
    }
    suspended.clear();
  };
  const pointer = (next: number) => {
    buttons = next;
    act({
      type: "pointer",
      ...place,
      buttons: (next & (1 | 8 | 16)) | ((next & 2) << 1) | ((next & 4) >> 1),
    });
  };
  const release = () => {
    for (const symbol of keys.values()) key(symbol, false);
    keys.clear();
    suspended.clear();
    if (buttons) pointer(0);
  };
  const focus = () => field.focus({ preventScroll: true });
  for (const name of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const)
    screen.addEventListener(
      name,
      (event) => {
        event.preventDefault();
        if (name === "pointerdown") {
          focus();
          screen.setPointerCapture(event.pointerId);
        }
        if (name !== "pointercancel") place = placeOf(screen, event);
        restoreModifiers(event);
        pointer(name === "pointercancel" ? 0 : event.buttons);
      },
      { signal },
    );
  screen.addEventListener(
    "lostpointercapture",
    () => {
      if (buttons) pointer(0);
    },
    { signal },
  );
  for (const name of ["auxclick", "contextmenu", "mousedown"])
    screen.addEventListener(name, (e) => e.preventDefault(), { signal });
  screen.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      restoreModifiers(event);
      act(wheel(screen, event));
    },
    { signal, passive: false },
  );
  field.addEventListener(
    "keydown",
    (event) => {
      event.stopPropagation();
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (matchesShortcut(event, "F8")) {
        event.preventDefault();
        leave();
        return;
      }
      if (
        event[pasteModifier] &&
        event.ctrlKey !== event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        eventKey(event) === "v"
      ) {
        const modifier = event.ctrlKey ? symbols.Control! : symbols.Meta!;
        for (const [id, symbol] of keys) {
          if (symbol !== modifier && symbol !== modifier + 1) continue;
          key(symbol, false);
          keys.delete(id);
          suspended.set(id, symbol);
        }
        return;
      }
      const symbol = symbolOf(event);
      if (!symbol) return;
      event.preventDefault();
      const id = event.code || event.key;
      restoreModifiers(event, id);
      const held = keys.get(id);
      if (held && held !== symbol) key(held, false);
      keys.set(id, symbol);
      key(symbol, true);
    },
    { signal },
  );
  field.addEventListener(
    "keyup",
    (event) => {
      event.stopPropagation();
      const id = event.code || event.key;
      suspended.delete(id);
      const symbol = keys.get(id);
      if (symbol) {
        keys.delete(id);
        key(symbol, false);
      }
    },
    { signal },
  );
  listenToText(field, act, signal);
  field.addEventListener("blur", release, { signal });
  field.ownerDocument.defaultView?.addEventListener("blur", release, { signal });
  focus();
  return () => {
    listening.abort();
    release();
  };
}
