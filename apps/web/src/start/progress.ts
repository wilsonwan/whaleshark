import { showView } from "../history/history";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";

/** Whether Getting started was finished or set aside, on this computer. */
export const gettingStartedDone = () => readSavedSetting("shown.gettingStarted");

export const finishGettingStarted = () => writeSavedSetting("shown.gettingStarted", true);

/** Opens the Getting started page in the centre area. */
export function openGettingStarted(): void {
  showView({ kind: "start" });
}
