export function layerVisible(layer: HTMLElement) {
  if (layer.closest("[data-closed],[hidden],[inert]")) return false;
  for (let node: HTMLElement | null = layer; node; node = node.parentElement) {
    if (node.style.display === "none") return false;
  }
  return true;
}

const dialogs = ':is([role="dialog"],[role="alertdialog"]):not([data-ending-style])';
const menus =
  '[role="menu"]:not([data-ending-style]),.floating-layer:not([data-ending-style]):is([role="listbox"],:has([role="listbox"]))';

const visible = (layers: string) =>
  [...document.querySelectorAll<HTMLElement>(layers)].filter(layerVisible);

export const dialogOpen = () => visible(dialogs).length > 0;

export const menuOpen = () => visible(menus).length > 0;

/** Whether the dialog or menu that opened last holds the element, or none is open. */
export const inFrontLayer = (element: Element) =>
  visible(`${dialogs},${menus}`).at(-1)?.contains(element) ?? true;
