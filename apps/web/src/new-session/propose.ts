import { draftFor, newSessionKey, type Draft } from "../composer/drafts";
import { showView } from "../history/history";
import type { SessionSource } from "../sessions";
import { getMemory, memoryFor, remember, selectTarget, type WorktreeChoice } from "./memory";

/** Why the New session view cannot take another message now, or nothing when it can. */
export function proposalBlocked(machine: string) {
  const target = memoryFor(machine);
  if (getMemory().starting || target.starting) return "Wait for the outstanding session to start.";
  if (target.incoming?.reserved())
    return "A message is waiting for a clone. Wait for it to send or press Edit in New session.";
  const state = draftFor(newSessionKey, machine).read();
  if (state.chips.length) return "Finish or remove attachments in New session first.";
  if (
    state.taking ||
    state.dictation?.kind === "listening" ||
    state.dictation?.kind === "transcribing"
  )
    return "Finish editing the message in New session first.";
}

export function replacesMessage(source: SessionSource, machine: string) {
  return (
    draftFor(newSessionKey, machine).occupied || (!source.forMachine && !!memoryFor(machine).draft)
  );
}

/** Opens New session in a project with a message to complete or send, in place of the one there. */
export function proposeMessage(
  source: SessionSource,
  machine: string,
  /** Without one, New session chooses. */
  project: string | undefined,
  message: Pick<ReturnType<Draft["read"]>, "text"> &
    Partial<Pick<ReturnType<Draft["read"]>, "issue" | "from" | "base">>,
  choice?: WorktreeChoice,
) {
  if (proposalBlocked(machine)) return;
  selectTarget(machine, project);
  if (choice) remember({ choice });
  draftFor(newSessionKey, machine).update({
    issue: undefined,
    from: undefined,
    base: undefined,
    ...message,
    spans: [],
    copied: undefined,
    dictation: undefined,
    failure: null,
  });
  if (!source.forMachine) remember({ draft: message.text });
  showView({ kind: "new" });
}
