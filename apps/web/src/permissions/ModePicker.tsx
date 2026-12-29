import { sessionDraft } from "../composer/drafts";
import { knownAgent, useAgentList, useKnownAgent } from "../new-session/agents";
import {
  families,
  type Families,
  actionState,
  useSource,
  useFromSource,
  type Session,
} from "../sessions";
import { useState } from "react";
import type { SelectItem } from "../ui/Select";
import { useSelectAction } from "../ui/useSelectAction";
import {
  enforcerDescriptions,
  isPermissionMode,
  modeName,
  permissionModes,
  type OfferedMode,
  type PermissionMode,
} from "./modes";

/** The options of a mode picker: the offered modes in ladder order, each with who enforces it. */
export const modeItems = (offered: readonly OfferedMode[]): SelectItem<PermissionMode>[] =>
  permissionModes.flatMap((mode) => {
    const found = offered.find((candidate) => candidate.mode === mode);
    return found
      ? [{ value: mode, label: modeName(mode), detail: enforcerDescriptions[found.enforcedBy] }]
      : [];
  });

function ceiling(tree: Families, id: string) {
  const path = tree.paths.get(id);
  if (!path || path.broken) return -1;
  let maximum = permissionModes.length - 1;
  for (const parent of path.parents) {
    if (!parent.mode || !isPermissionMode(parent.mode)) return -1;
    maximum = Math.min(maximum, permissionModes.indexOf(parent.mode));
  }
  return maximum;
}

export const modeNotChanged =
  "The permission mode did not change: the session changed while it was chosen. Choose it again.";

export function useSessionMode(session: Session) {
  const source = useSource();
  const { reload } = useAgentList(source);
  const { busy: switching, run } = useSelectAction();
  const [next, setNext] = useState<{ session: string; mode: PermissionMode }>();
  const offered = useKnownAgent(source, session.agent)?.modes ?? null;

  const limit = useFromSource((state) => ceiling(families(state?.sessions), session.id));
  const mode = session.mode;
  const refusal = (next: PermissionMode) => {
    if (permissionModes.indexOf(next) <= limit) return undefined;
    return limit < 0
      ? "Whaleshark can’t check the permissions of the session that started this subagent, so you can’t change the subagent’s permissions yet."
      : "A subagent cannot have a higher permission mode than the session that started it";
  };
  const choose = (next: string) => {
    if (next === mode || !isPermissionMode(next) || switching) return;
    const draft = sessionDraft(source, session.id);
    const tree = families(actionState(source, source.getConnection())?.sessions);
    if (
      tree.directory.get(session.id)?.agent !== session.agent ||
      tree.directory.get(session.id)?.mode !== mode ||
      !knownAgent(source, session.agent)?.modes?.some((item) => item.mode === next) ||
      permissionModes.indexOf(next) > ceiling(tree, session.id)
    ) {
      draft.update({ failure: modeNotChanged });
      reload();
      return;
    }
    setNext({ session: session.id, mode: next });
    void run(() => source.setMode(session.id, next)).then((outcome) => {
      if (outcome.ok) return;
      draft.update({ failure: outcome.failure.message });
      reload();
    });
  };

  return {
    mode: offered?.length ? mode : null,
    next: switching && next?.session === session.id ? next.mode : undefined,
    refusal,
    choose,
    switching,
  };
}
