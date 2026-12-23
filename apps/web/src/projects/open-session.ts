import { composerOf, focusComposer } from "../composer";
import { showView } from "../history";
import { chooseTarget, newSessionKey, remember } from "../new-session";
import { closeOverlaysTo } from "../shell";

/** Closes what is open and shows New session with the project chosen. */
export function openSession(project: string, machine?: string) {
  if (machine) chooseTarget(machine, project);
  else remember({ project });
  showView({ kind: "new" });
  closeOverlaysTo(() => composerOf(newSessionKey));
  focusComposer(newSessionKey);
}
