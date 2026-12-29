import { focusComposer } from "../composer";
import { useAnswerLock, useUnlock } from "../ui/AnswerLock";
import { StateBar } from "./StateBar";

/** What stands in the place of the message box while a project is paused. It needs its lock. */
export function PausedBar({ session }: { session?: string }) {
  const lock = useAnswerLock();
  const { failure, isOff, unlock } = useUnlock(lock, () => {
    if (session !== undefined) focusComposer(session);
  });
  return (
    lock && (
      <StateBar
        label="Paused project"
        words={lock.words}
        action={lock.action}
        disabled={isOff}
        failure={failure}
        onPress={unlock}
      />
    )
  );
}
