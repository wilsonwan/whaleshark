import { currentView, getHistory, showView } from "../history";
import { closeOverlaysTo } from "../shell";
import { focusOnceShown } from "../ui/focus-once-shown";

export const newHereMark = "data-new-here";

const firstAction = () =>
  document.querySelector<HTMLElement>(`[${newHereMark}]`) ??
  document.querySelector<HTMLElement>("[data-folder-actions]");

/** Closes what is open and shows the page of a project, by the id of its entry or of its project. */
export function showProject(id: string, focusAgent?: string) {
  const fromSettings = currentView(getHistory()).kind === "settings";
  const view = { kind: "project", id } as const;
  showView(view, () => {
    const target = () => {
      if (!focusAgent) return firstAction();
      const switches = Array.from(
        document.querySelectorAll<HTMLElement>("[data-folder-agent]"),
      ).filter((item) => item.dataset.folderId === id);
      return switches.find((item) => item.dataset.folderAgent === focusAgent) ?? switches[0];
    };
    closeOverlaysTo(() => target() ?? firstAction());
    if (fromSettings || focusAgent)
      focusOnceShown(
        () => target() ?? undefined,
        () => currentView(getHistory()) === view,
      );
  });
}
