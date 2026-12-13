import { openedSession } from "../sessions/current";
import type { Session } from "../sessions/model";

type Command = (session: Session, run: boolean) => boolean;
let command: Command | undefined;
export function registerMove(next: Command) {
  command = next;
  return () => {
    if (command === next) command = undefined;
  };
}
export function moveAvailable() {
  const opened = openedSession();
  return !!opened && !!command?.(opened.session, false);
}
export function moveOpened() {
  const opened = openedSession();
  if (opened) command?.(opened.session, true);
}
