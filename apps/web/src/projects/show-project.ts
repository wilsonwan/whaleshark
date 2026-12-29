import { currentView, getHistory, showView } from "../history";
import { closeOverlaysTo } from "../shell";
import { focusOnceShown } from "../ui/focus-once-shown";

export const newHereMark = "data-new-here";

const firstAction = () =>
  document.querySelector<HTMLElement>(`[${newHereMark}]`) ??
  document.querySelector<HTMLElement>("[data-folder-actions]");

/** Closes what is open and shows the page of a project, by the id of its entry or of its project. */
export function showProject(id: string) {
  const fromSettings = currentView(getHistory()).kind === "settings";
  const view = { kind: "project", id } as const;
  showView(view, () => {
    closeOverlaysTo(firstAction);
    if (fromSettings)
      focusOnceShown(
        () => firstAction() ?? undefined,
        () => currentView(getHistory()) === view,
      );
  });
}
