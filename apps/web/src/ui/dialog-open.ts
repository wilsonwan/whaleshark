export function layerVisible(layer: HTMLElement) {
  if (layer.closest("[data-closed],[hidden],[inert]")) return false;
  for (let node: HTMLElement | null = layer; node; node = node.parentElement) {
    if (node.style.display === "none") return false;
  }
  return true;
}

export function dialogOpen() {
  return [
    ...document.querySelectorAll<HTMLElement>(
      ':is([role="dialog"],[role="alertdialog"]):not([data-ending-style])',
    ),
  ].some(layerVisible);
}
