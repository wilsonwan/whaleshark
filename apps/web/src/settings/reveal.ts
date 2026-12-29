export const settingNameMark = "data-setting-name";
export const foundMark = "data-found";
/** The setting Dictation is opened on to get the chosen model. */
export const getModelSetting = "Get a model";

/** How long a found setting stays highlighted, in milliseconds. */
export const foundMs = 1600;
/** How many frames to wait for the setting's row, while its page renders. */
const waitFrames = 60;
/** For how many frames the row is kept in view: a narrow window lays a new page out again. */
const settleFrames = 10;
const control =
  "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex='0']";

/** The row of the named setting, with what it is folded away in opened. */
function unfoldedRow(container: HTMLElement | null, name: string): HTMLElement | undefined {
  const row = [...(container?.querySelectorAll<HTMLElement>(`[${settingNameMark}]`) ?? [])].find(
    (element) => element.getAttribute(settingNameMark) === name,
  );
  const fold = row?.closest("details");
  if (fold) fold.open = true;
  return row;
}

/** The first control of the named setting's row inside the container, if the row is there. */
export function settingControl(container: HTMLElement | null, name: string): HTMLElement | null {
  return unfoldedRow(container, name)?.querySelector<HTMLElement>(control) ?? null;
}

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
    row = unfoldedRow(container(), name);
    if (!row) {
      if (++frame < waitFrames) request = requestAnimationFrame(look);
      return;
    }
    const center = (left: number) => {
      row?.scrollIntoView?.({ block: "center" });
      if (left > 0) request = requestAnimationFrame(() => center(left - 1));
    };
    center(settleFrames);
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
