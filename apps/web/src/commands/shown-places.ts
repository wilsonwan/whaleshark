import { arePlaceCapsShown, holdOrder, letOrderGo, placedRows, showPlaceCaps } from "../sessions";
import { capsOf } from "../ui/key-caps";
import { shortcutContext } from "./shortcut-context";
import { isPlace } from "./choices";
import { sameKeys } from "./chosen-keys";
import { isCovered } from "./covered";
import { commandForKey, commands, commandsWith } from "./registry";
import { parseShortcut, type KeyEventLike } from "./shortcuts";

/** In milliseconds. */
const placesDelay = 300;

const modifiers = ["Control", "Alt", "Shift", "Meta", "AltGraph"];
const places = commands.filter(({ id }) => isPlace(id));

type Held = Pick<KeyEventLike, "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

function capsWith({ ctrlKey, altKey, shiftKey, metaKey }: Held) {
  if (metaKey) return [];
  return places.map(({ id, shortcuts }) => {
    const keys = shortcuts.find((one) => {
      const { ctrl, alt, shift } = parseShortcut(one);
      const isHeld = ctrl === ctrlKey && alt === altKey && shift === shiftKey;
      return isHeld && (ctrl || alt || shift);
    });
    if (!keys) return undefined;
    const first = commandsWith((one) => sameKeys(one, keys), undefined, shortcutContext).find(
      (it) => it.available(),
    );
    return first?.id === id ? capsOf(keys).at(-1) : undefined;
  });
}

let timer: ReturnType<typeof setTimeout> | undefined;
let isHeldAlone = false;

function hide() {
  clearTimeout(timer);
  isHeldAlone = false;
  showPlaceCaps();
}

function show(held: Held) {
  if (isCovered()) return;
  holdOrder();
  const caps = capsWith(held);
  showPlaceCaps(
    new Map(
      placedRows().flatMap((id, index) => {
        const cap = caps[index];
        return cap === undefined ? [] : [[id, cap] as const];
      }),
    ),
  );
}

function showSoon(held: Held) {
  clearTimeout(timer);
  isHeldAlone = capsWith(held).some(Boolean);
  if (isHeldAlone) timer = setTimeout(() => show(held), placesDelay);
}

function heldWith({ key, ctrlKey, altKey, shiftKey, metaKey }: KeyboardEvent): Held {
  return {
    ctrlKey: ctrlKey || key === "Control",
    altKey: altKey || key === "Alt",
    shiftKey: shiftKey || key === "Shift",
    metaKey: metaKey || key === "Meta" || key === "AltGraph",
  };
}

const isForOtherComputer = ({ target }: Event) =>
  target instanceof HTMLElement && target.hasAttribute("data-desktop-input");

const isRecording = () => document.querySelector("[data-record-shortcut]") !== null;

export function placesKeyDown(event: KeyboardEvent) {
  if (isForOtherComputer(event) || isRecording()) return hide();
  const held = heldWith(event);
  if (modifiers.includes(event.key)) {
    if (event.repeat) return;
    hide();
    const isFirst = event.key === "Control" ? !held.altKey : event.key === "Alt" && !held.ctrlKey;
    if (isFirst) letOrderGo();
    showSoon(held);
    return;
  }
  if (!held.ctrlKey && !held.altKey) letOrderGo();
  if (!isPlace(commandForKey(event)?.id ?? "")) return hide();
  if (isHeldAlone && !arePlaceCapsShown() && !event.repeat) showSoon(held);
}

export function placesKeyUp(event: KeyboardEvent) {
  if (!modifiers.includes(event.key)) return;
  hide();
  const isHeld = (key: string, flag: boolean) => flag && event.key !== key;
  if (!isHeld("Control", event.ctrlKey) && !isHeld("Alt", event.altKey)) letOrderGo();
}

export function leavePlaces() {
  hide();
  letOrderGo();
}

/** A key that is let go while another window has the focus sends no event here. */
export function placesPointerMove({ ctrlKey, altKey, shiftKey }: PointerEvent) {
  if (!ctrlKey && !altKey && !shiftKey) leavePlaces();
}
