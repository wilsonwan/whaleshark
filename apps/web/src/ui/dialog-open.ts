export function layerVisible(layer: HTMLElement) {
  if (layer.closest("[data-closed],[hidden],[inert]")) return false;
  for (let node: HTMLElement | null = layer; node; node = node.parentElement) {
    if (node.style.display === "none") return false;
  }
  return true;
}

const anyVisible = (layers: string) =>
  [...document.querySelectorAll<HTMLElement>(layers)].some(layerVisible);

export const dialogOpen = () =>
  anyVisible(':is([role="dialog"],[role="alertdialog"]):not([data-ending-style])');

export const menuOpen = () =>
  anyVisible(
    '[role="menu"]:not([data-ending-style]),.floating-layer:not([data-ending-style]):is([role="listbox"],:has([role="listbox"]))',
  );
