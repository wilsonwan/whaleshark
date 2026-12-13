import { overlayOpen, subscribeOverlays } from "./overlays";
export function placeNative(
  element: HTMLElement,
  place: (rect: Pick<DOMRect, "x" | "y" | "width" | "height"> | null) => void,
) {
  let last = "";
  const update = () => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const covered =
      overlayOpen() ||
      document.querySelector(
        '[data-request-panel],[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]',
      ) ||
      [...document.querySelectorAll(".floating-layer")].some((layer) => {
        const r = layer.getBoundingClientRect();
        return r.left < x + width && r.right > x && r.top < y + height && r.bottom > y;
      });
    const rect = covered ? null : { x, y, width, height };
    const next = JSON.stringify(rect);
    if (last !== next) place(rect);
    last = next;
  };
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
  resize?.observe(element);
  const pane = element.closest('[data-region="tools"]');
  if (pane) resize?.observe(pane);
  pane?.addEventListener("transitionend", update);
  const layers = new MutationObserver(update);
  layers.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["role", "hidden", "data-open"],
  });
  const stop = subscribeOverlays(update);
  window.addEventListener("resize", update);
  update();
  return () => {
    stop();
    resize?.disconnect();
    pane?.removeEventListener("transitionend", update);
    layers.disconnect();
    window.removeEventListener("resize", update);
    place(null);
  };
}
