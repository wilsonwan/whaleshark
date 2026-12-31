import { columnFocus } from "../ui/ListDetail";

const order = ["sidebar", "page", "box", "side"] as const;
type Part = (typeof order)[number];

const sidebar = '[data-region="sidebar"]';
const sidePanes = '[data-region="tools"], [data-region="project"]';
const messageBox = "[data-message-box]";
const controls =
  'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

const remembered = new Map<Part, HTMLElement>();
let webPage: Element | null = null;
let forwarded = false;

/** Runs something as a key that was pressed in a web page, which lies in `place`. */
export function pressedIn(place: Element | null, run: () => void) {
  webPage = place;
  forwarded = true;
  try {
    run();
  } finally {
    webPage = null;
    forwarded = false;
  }
}

export const fromPreview = () => forwarded;

function partOf(element: Element | null): Part | undefined {
  if (!element) return undefined;
  if (element.closest(sidebar)) return "sidebar";
  if (element.closest(sidePanes)) return "side";
  if (!element.closest("main")) return undefined;
  return element.closest(messageBox) ? "box" : "page";
}

function takesFocus(element: HTMLElement | null | undefined) {
  if (!element?.isConnected || element.closest("[inert], [hidden]")) return false;
  element.focus({ focusVisible: true } as FocusOptions);
  return document.activeElement === element;
}

const within = (parts: string, wanted: string) =>
  [...document.querySelectorAll<HTMLElement>(parts)].flatMap((part) => [
    ...part.querySelectorAll<HTMLElement>(wanted),
  ]);

/** The page itself can take the focus only for as long as it has it. */
function pageTakesFocus(main: HTMLElement | null) {
  if (!main) return false;
  if (main.hasAttribute("tabindex")) return takesFocus(main);
  main.tabIndex = -1;
  const isTaken = takesFocus(main);
  if (isTaken)
    main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
  else main.removeAttribute("tabindex");
  return isTaken;
}

const enter: Record<Part, (box: HTMLElement | null) => boolean> = {
  sidebar: () =>
    [...within(sidebar, '[data-row-id][aria-current="page"]'), ...within(sidebar, controls)].some(
      takesFocus,
    ),
  page: () => {
    const main = document.querySelector("main");
    const conversation = main?.querySelector<HTMLElement>(
      '[data-conversation] [aria-label="Conversation"]',
    );
    return (
      takesFocus(conversation) || (!!main && takesFocus(columnFocus(main))) || pageTakesFocus(main)
    );
  },
  box: (box) =>
    partOf(box) === "box"
      ? takesFocus(box)
      : within("main", `${messageBox} textarea`).some(takesFocus),
  side: () =>
    [
      ...within(sidePanes, '[role="tab"][aria-selected="true"]'),
      ...within(sidePanes, "[data-tab-list] button"),
      ...within(sidePanes, controls),
    ].some(takesFocus),
};

function returnTo(part: Part) {
  const element = remembered.get(part);
  return partOf(element ?? null) === part && takesFocus(element);
}

/** Where the way begins: at a part, between two of them, or outside at either end. */
function placeIn(from: Element | null, part: Part | undefined, step: 1 | -1) {
  if (part) return order.indexOf(part);
  if (from?.closest('[data-region="bottom"]')) return order.indexOf("side") - 0.5;
  return step === 1 ? -1 : order.length;
}

/** Gives the focus to the next part of the window that can take it, or to the one before. */
export function goToPart(step: 1 | -1, box: HTMLElement | null) {
  const active = document.activeElement;
  const from = webPage ?? active;
  const part = partOf(from);
  if (part) {
    if (active instanceof HTMLElement && from?.contains(active)) remembered.set(part, active);
    else remembered.delete(part);
  }
  const place = placeIn(from, part, step);
  const first = step === 1 ? Math.floor(place) + 1 : Math.ceil(place) - 1;
  for (let count = 0; count < order.length; count++) {
    const next = order[(first + step * count + 2 * order.length) % order.length]!;
    if (next !== part && (returnTo(next) || enter[next](box))) return;
  }
}

/** For tests: forgets what had the focus in each part. */
export function resetWindowParts() {
  remembered.clear();
}
