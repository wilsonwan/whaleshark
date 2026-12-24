import { showView } from "../history";
import { closeOverlaysTo } from "../shell";

export const newHereMark = "data-new-here";

/** Closes what is open and shows the page of a project, by the id of its entry or of its project. */
export function showProject(id: string) {
  showView({ kind: "project", id });
  closeOverlaysTo(() => document.querySelector<HTMLElement>(`[${newHereMark}]`));
}
