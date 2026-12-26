/** The server takes touches, keys and text for a device, see `DeviceInput`. */
export const deviceInputFeature = "device-input";

/** In the order of their numbers on the wire, so a new one goes to the end. */
export const deviceKeys = [
  "back",
  "home",
  "recents",
  "enter",
  "backspace",
  "delete",
  "tab",
  "escape",
  "up",
  "down",
  "left",
  "right",
  "start",
  "end",
  "pageUp",
  "pageDown",
] as const;
export type DeviceKey = (typeof deviceKeys)[number];

const touchPhases = ["down", "up", "move", "cancel"] as const;
export type DeviceTouchPhase = (typeof touchPhases)[number];

/** The most bytes of UTF-8 in one text. */
export const maxDeviceTextBytes = 16 * 1024;
/** The fingers of one client, numbered from 0. */
export const maxDeviceFingers = 10;
/** The most that one frame scrolls, in steps of a mouse wheel. */
export const maxDeviceScroll = 16;

/** A place on the screen, from 0 to 1 of its width and height. */
export interface DevicePlace {
  x: number;
  y: number;
}

/** What a person does to a device. */
export type DeviceInput =
  | ({ type: "touch"; phase: DeviceTouchPhase; finger: number } & DevicePlace)
  /** In steps of a mouse wheel. Positive goes on to the right and to the end. */
  | ({ type: "scroll"; right: number; down: number } & DevicePlace)
  /** A whole press. */
  | { type: "key"; key: DeviceKey }
  | { type: "text"; text: string }
  /** Turns the screen between upright and sideways. */
  | { type: "rotate" };

const kind = { touch: 3, scroll: 4, key: 5, text: 6, rotate: 7, pointer: 8, keysym: 9 } as const;
const places = 0xffff;
const scrollParts = 256;

const clamp = (value: number, least: number, most: number) =>
  Math.min(most, Math.max(least, value));

function writePlace(view: DataView, at: number, { x, y }: DevicePlace): void {
  view.setUint16(at, Math.round(clamp(x, 0, 1) * places));
  view.setUint16(at + 2, Math.round(clamp(y, 0, 1) * places));
}
const readPlace = (view: DataView, at: number): DevicePlace => ({
  x: view.getUint16(at) / places,
  y: view.getUint16(at + 2) / places,
});

/** Throws when a text is longer than `maxDeviceTextBytes`. */
export function encodeDeviceInput(input: DeviceInput): Uint8Array {
  if (input.type === "rotate") return Uint8Array.of(kind.rotate);
  if (input.type === "key") return Uint8Array.of(kind.key, deviceKeys.indexOf(input.key));
  if (input.type === "text") {
    const text = new TextEncoder().encode(input.text);
    if (text.length > maxDeviceTextBytes)
      throw new RangeError(`A text for a device has at most ${maxDeviceTextBytes} bytes`);
    const bytes = new Uint8Array(1 + text.length);
    bytes[0] = kind.text;
    bytes.set(text, 1);
    return bytes;
  }
  if (input.type === "touch") {
    const bytes = new Uint8Array(7);
    bytes.set([kind.touch, touchPhases.indexOf(input.phase), input.finger]);
    writePlace(new DataView(bytes.buffer), 3, input);
    return bytes;
  }
  const bytes = new Uint8Array(9);
  const view = new DataView(bytes.buffer);
  bytes[0] = kind.scroll;
  writePlace(view, 1, input);
  const steps = (value: number) =>
    Math.round(clamp(value, -maxDeviceScroll, maxDeviceScroll) * scrollParts);
  view.setInt16(5, steps(input.right));
  view.setInt16(7, steps(input.down));
  return bytes;
}

/** Undefined for data that is not whole or of a kind this version does not know. */
export function decodeDeviceInput(data: Uint8Array): DeviceInput | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] === kind.rotate) return { type: "rotate" };
  if (data[0] === kind.key) {
    const key = deviceKeys[data[1] ?? -1];
    return key && { type: "key", key };
  }
  if (data[0] === kind.text) {
    if (data.length < 2 || data.length > 1 + maxDeviceTextBytes) return;
    return { type: "text", text: new TextDecoder().decode(data.subarray(1)) };
  }
  if (data[0] === kind.touch && data.length >= 7) {
    const phase = touchPhases[data[1]!];
    const finger = data[2]!;
    if (!phase || finger >= maxDeviceFingers) return;
    return { type: "touch", phase, finger, ...readPlace(view, 3) };
  }
  if (data[0] !== kind.scroll || data.length < 9) return;
  const steps = (at: number) =>
    clamp(view.getInt16(at) / scrollParts, -maxDeviceScroll, maxDeviceScroll);
  return { type: "scroll", ...readPlace(view, 1), right: steps(5), down: steps(7) };
}

export type DesktopInput =
  | ({ type: "pointer"; buttons: number } & DevicePlace)
  | { type: "keysym"; keysym: number; down: boolean };

export function encodeDesktopInput(input: DesktopInput): Uint8Array {
  const bytes = new Uint8Array(6);
  const view = new DataView(bytes.buffer);
  if (input.type === "pointer") {
    bytes.set([kind.pointer, input.buttons & 31]);
    writePlace(view, 2, input);
  } else {
    bytes.set([kind.keysym, Number(input.down)]);
    view.setUint32(2, input.keysym);
  }
  return bytes;
}

export function decodeDesktopInput(data: Uint8Array): DesktopInput | undefined {
  if (data.length < 6) return;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] === kind.pointer && data[1]! <= 31)
    return { type: "pointer", buttons: data[1]!, ...readPlace(view, 2) };
  if (data[0] === kind.keysym && data[1]! <= 1 && view.getUint32(2))
    return { type: "keysym", down: !!data[1], keysym: view.getUint32(2) };
}
