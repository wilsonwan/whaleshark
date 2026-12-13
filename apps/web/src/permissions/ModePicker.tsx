import { LoaderCircle } from "lucide-react";
import { sessionDraft } from "../composer/drafts";
import { knownAgent, useAgentList, useKnownAgent } from "../new-session/agents";
import { families, type Families } from "../sessions/subagents";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import type { Session } from "../sessions/model";
import { Select, type SelectItem } from "../ui/Select";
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

export function SessionModePicker({ session }: { session: Session }) {
  const source = useSource();
  const connection = useConnection();
  const { reload } = useAgentList(source);
  const { busy: switching, wrapper, run } = useSelectAction();
  const offered = useKnownAgent(source, session.agent)?.modes ?? null;

  const limit = ceiling(families(useSourceState()?.sessions), session.id);
  const mode = session.mode;
  if (mode === null || !offered || offered.length === 0) return null;
  const items: SelectItem<string>[] = modeItems(offered).map((item) =>
    permissionModes.indexOf(item.value) > limit
      ? {
          ...item,
          disabled: true,
          detail:
            "A subagent cannot have a higher permission mode than the session that started it",
        }
      : item,
  );
  if (!items.some((item) => item.value === mode)) {
    const current = { value: mode, label: modeName(mode), disabled: true };
    const rank = isPermissionMode(mode) ? permissionModes.indexOf(mode) : -1;
    const at = items.findIndex(
      (item) => permissionModes.indexOf(item.value as PermissionMode) > rank,
    );
    items.splice(at === -1 ? items.length : at, 0, current);
  }

  const choose = (next: string) => {
    if (next === mode || !isPermissionMode(next) || switching) return;
    const tree = families(source.getState()?.sessions);
    if (
      source.getConnection() !== connection ||
      tree.directory.get(session.id)?.agent !== session.agent ||
      tree.directory.get(session.id)?.mode !== mode ||
      !knownAgent(source, session.agent)?.modes?.some((item) => item.mode === next) ||
      permissionModes.indexOf(next) > ceiling(tree, session.id)
    )
      return;
    const draft = sessionDraft(source, session.id);
    void run(() => source.setMode(session.id, next)).then((outcome) => {
      if (outcome.ok) return;
      draft.update({ failure: outcome.failure.message });
      reload();
    });
  };

  return (
    <div ref={wrapper} className="@container w-56 max-w-full min-w-0">
      <Select
        aria-label="Permission mode"
        aria-busy={switching || undefined}
        items={items}
        value={mode}
        onValueChange={choose}
        disabled={switching || limit < 0}
        icon={switching ? <LoaderCircle aria-hidden data-spinner className="animate-spin" /> : null}
      />
    </div>
  );
}
