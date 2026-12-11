import { LoaderCircle } from "lucide-react";
import { useRef } from "react";
import { showFailure } from "../composer/failures";
import { useAgentList } from "../new-session/agents";
import { useSource } from "../sessions/data";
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

export function SessionModePicker({ session }: { session: Session }) {
  const source = useSource();
  const { list, reload } = useAgentList(source);
  const { busy: switching, wrapper, run } = useSelectAction();
  const lastOffered = useRef<readonly OfferedMode[] | null>(null);
  if (list.status === "listed") {
    lastOffered.current = list.agents.find((agent) => agent.id === session.agent)?.modes ?? null;
  }

  const mode = session.mode;
  if (mode === null || !lastOffered.current || lastOffered.current.length === 0) return null;
  const items: SelectItem<string>[] = modeItems(lastOffered.current);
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
    void run(() => source.setMode(session.id, next)).then((outcome) => {
      if (outcome.ok) return;
      showFailure(session.id, outcome.failure.message);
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
        disabled={switching}
        icon={switching ? <LoaderCircle aria-hidden data-spinner className="animate-spin" /> : null}
      />
    </div>
  );
}
