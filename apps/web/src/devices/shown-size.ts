const settleMs = 300;

/**
 * Tells how large an element is on the display, in the display's own pixels: the first time at once,
 * and later when its size has stayed the same for a moment. Not while it is hidden.
 */
export function followSize(
  own: Window & typeof globalThis,
  element: Element,
  settled: (width: number, height: number) => void,
): () => void {
  let told = "";
  let timer: number | undefined;
  const tell = () => {
    const { width, height } = element.getBoundingClientRect();
    const density = own.devicePixelRatio || 1;
    const size = [Math.round(width * density), Math.round(height * density)] as const;
    if (!size[0] || !size[1] || told === size.join()) return;
    told = size.join();
    settled(...size);
  };
  const changed = () => {
    own.clearTimeout(timer);
    if (!told) tell();
    else timer = own.setTimeout(tell, settleMs);
  };
  const observer =
    typeof own.ResizeObserver === "undefined" ? undefined : new own.ResizeObserver(changed);
  observer?.observe(element);
  own.addEventListener("resize", changed);
  changed();
  return () => {
    own.clearTimeout(timer);
    observer?.disconnect();
    own.removeEventListener("resize", changed);
  };
}
