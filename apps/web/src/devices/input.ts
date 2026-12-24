import {
  maxDeviceFingers,
  maxDeviceTextBytes,
  type DeviceInput,
  type DeviceKey,
  type DeviceTouchPhase,
} from "@whaleshark/protocol";

const keys: Record<string, DeviceKey> = {
  Enter: "enter",
  Backspace: "backspace",
  Delete: "delete",
  Escape: "back",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "start",
  End: "end",
  PageUp: "pageUp",
  PageDown: "pageDown",
};
/** What Chromium reports for one step of a mouse wheel, in pixels and in lines. */
const stepPixels = 100;
const stepLines = 3;
const maxBytesPerCharacter = 3;

function pieces(text: string): string[] {
  const length = Math.floor(maxDeviceTextBytes / maxBytesPerCharacter);
  const found: string[] = [];
  for (let from = 0; from < text.length;) {
    let to = Math.min(text.length, from + length);
    if (to < text.length && /[\ud800-\udbff]/.test(text[to - 1]!)) to--;
    found.push(text.slice(from, to));
    from = to;
  }
  return found;
}

/**
 * Turns what the person does with the pointer on `screen`, and with the keyboard while `field` has
 * the focus, into input for the device, until the returned function is called. Tab and shortcuts
 * with Ctrl, Alt or Meta stay with the app.
 */
export function listenToPerson(
  screen: HTMLElement,
  field: HTMLTextAreaElement,
  act: (input: DeviceInput) => void,
): () => void {
  const fingers = new Map<number, number>();
  const placeOf = (event: MouseEvent) => {
    const box = screen.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };
  const touch = (event: PointerEvent, phase: DeviceTouchPhase) => {
    const finger = fingers.get(event.pointerId);
    if (finger !== undefined) act({ type: "touch", phase, finger, ...placeOf(event) });
  };
  const freeFinger = () => {
    const used = new Set(fingers.values());
    return Array.from({ length: maxDeviceFingers }, (_, n) => n).find((n) => !used.has(n));
  };
  const send = () => {
    const text = field.value;
    field.value = "";
    for (const piece of pieces(text)) act({ type: "text", text: piece });
  };

  const listening = new AbortController();
  const { signal } = listening;
  screen.addEventListener(
    "pointerdown",
    (event) => {
      const finger = freeFinger();
      if (event.button !== 0 || finger === undefined) return;
      event.preventDefault();
      field.focus({ preventScroll: true });
      screen.setPointerCapture(event.pointerId);
      fingers.set(event.pointerId, finger);
      touch(event, "down");
    },
    { signal },
  );
  screen.addEventListener("pointermove", (event) => touch(event, "move"), { signal });
  for (const [name, phase] of [
    ["pointerup", "up"],
    ["pointercancel", "cancel"],
  ] as const)
    screen.addEventListener(
      name,
      (event) => {
        touch(event, phase);
        fingers.delete(event.pointerId);
      },
      { signal },
    );
  screen.addEventListener("mousedown", (event) => event.preventDefault(), { signal });
  screen.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      const step = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? stepPixels : stepLines;
      const [right, down] = [event.deltaX / step, event.deltaY / step];
      act({ type: "scroll", ...placeOf(event), right, down });
    },
    { signal, passive: false },
  );
  field.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === "Tab") return;
      event.stopPropagation();
      const key = keys[event.key];
      if (!key) return;
      event.preventDefault();
      act({ type: "key", key });
    },
    { signal },
  );
  field.addEventListener(
    "input",
    (event) => {
      if (!(event as InputEvent).isComposing) send();
    },
    { signal },
  );
  field.addEventListener("compositionend", send, { signal });
  return () => listening.abort();
}
