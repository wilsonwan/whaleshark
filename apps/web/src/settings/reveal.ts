export const settingNameMark = "data-setting-name";
export const foundMark = "data-found";

/** How long a found setting stays highlighted, in milliseconds. */
export const foundMs = 1600;
/** How many frames to wait for the setting's row, while its page renders. */
const waitFrames = 60;
const control =
  "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex='0']";

/**
 * Scrolls the row of the named setting into view inside the container, focuses its first control
 * unless the focus moved elsewhere while the row was awaited, and highlights it briefly.
 * Gives a function that stops the search and the highlight.
 */
export function revealSetting(container: () => HTMLElement | null, name: string): () => void {
  let frame = 0;
  let request = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let row: HTMLElement | undefined;
  const focused = document.activeElement;
  const look = () => {
    row = [...(container()?.querySelectorAll<HTMLElement>(`[${settingNameMark}]`) ?? [])].find(
      (element) => element.getAttribute(settingNameMark) === name,
    );
    if (!row) {
      if (++frame < waitFrames) request = requestAnimationFrame(look);
      return;
    }
    row.scrollIntoView?.({ block: "center" });
    const moved = document.activeElement !== focused && document.activeElement !== document.body;
    if (!moved) row.querySelector<HTMLElement>(control)?.focus({ preventScroll: true });
    row.setAttribute(foundMark, "");
    timer = setTimeout(() => row?.removeAttribute(foundMark), foundMs);
  };
  look();
  return () => {
    cancelAnimationFrame(request);
    clearTimeout(timer);
    row?.removeAttribute(foundMark);
  };
}
