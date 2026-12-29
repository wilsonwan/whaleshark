import { activeRecording, sendsWhenReady } from "./dictate";
import type { Draft } from "./drafts";

const nothing = "Nothing was attached, because ";

function cause(draft: Draft) {
  const { taking, dictation } = draft.read();
  if (taking === "send" || sendsWhenReady(dictation)) return "a message is being sent";
  if (taking === "edit") return "a waiting message is coming back to the box";
  const active = activeRecording(draft);
  if (!active) return undefined;
  return active.kind === "listening"
    ? "the box is recording"
    : "the box is still writing down what you said";
}

/** Why the box takes no files now, and what to do after that. Undefined while it takes them. */
export function busyReason(
  draft: Draft,
  count = 1,
  verb: "Drop" | "Paste" | "Choose" = "Drop",
): string | undefined {
  const why = cause(draft);
  return why && `${nothing}${why}. ${verb} the ${count === 1 ? "file" : "files"} again after that.`;
}

/** Whether a failure is such a reason, which stays to be read when the box is free again. */
export const isBusyReason = (failure: string | null) => !!failure?.startsWith(nothing);
