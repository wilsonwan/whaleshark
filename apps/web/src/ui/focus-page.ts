import { columnFocus } from "./ListDetail";

const takesFocus = (element: HTMLElement | null | undefined) => {
  element?.focus();
  return !!element && document.activeElement === element;
};

function mainTakesFocus() {
  const main = document.querySelector<HTMLElement>("main");
  if (!main || main.hasAttribute("tabindex")) return false;
  main.tabIndex = -1;
  if (!takesFocus(main)) {
    main.removeAttribute("tabindex");
    return false;
  }
  main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
  return true;
}

const paneControls = ['[role="tab"][aria-selected="true"]', "[data-tab-list] button", "button"];

function paneTakesFocus() {
  const controls = ["project", "tools", "bottom", "sidebar"].flatMap((region) =>
    paneControls.flatMap((control) => [
      ...document.querySelectorAll<HTMLElement>(`[data-region="${region}"] ${control}`),
    ]),
  );
  return controls.some(takesFocus);
}

/**
  Gives the focus to what is shown, for when nothing has it: the message box, else the list or the
  page, else the chosen tab or a button of a pane, since a pane can cover the page.
*/
export function focusPage(messageBox: HTMLElement | null) {
  return (
    takesFocus(messageBox) ||
    takesFocus(columnFocus(document)) ||
    mainTakesFocus() ||
    paneTakesFocus()
  );
}
