import { useOrderedFolders } from "../folder-pins";
import type { Mission } from "@whaleshark/protocol";
import { useState } from "react";
import { splitId, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useCall } from "./act";
import { agentIn, unable, useStartingAgent } from "./AgentLine";
import { BasicFields, check, type Basics, type Problems } from "./Fields";
import { Failure } from "./rows";
import type { Missions } from "../sessions";
import { WorkFields, type Work } from "./WorkFields";

export function EditMission({
  store,
  mission,
  finalFocus,
  onClose,
}: {
  store: Missions;
  mission: Mission;
  finalFocus?: () => HTMLElement | true;
  onClose: () => void;
}) {
  const source = useSource();
  const machine = source.machineId;
  const projects =
    useOrderedFolders()?.projects.filter(
      (row) => !row.withoutFolder && (!source.forMachine || row.machine === machine),
    ) ?? [];
  const from = useStartingAgent();
  const [original] = useState(mission);
  const [basics, setBasics] = useState<Basics>({
    title: mission.title,
    icon: mission.icon,
    goal: mission.goal,
    folders: mission.folders.map((id) => (source.forMachine ? `${machine}/${id}` : id)),
  });
  const [work, setWork] = useState<Work>({
    worker: mission.worker,
    maxSessions: mission.maxSessions,
    endless: mission.endless,
  });
  const [problems, report] = useState<Problems>({});
  const { busy, failure, call } = useCall(store);
  async function save() {
    const { worker, maxSessions, endless } = work;
    const other =
      worker &&
      (worker.agent !== original.worker.agent ||
        worker.model !== original.worker.model ||
        worker.thinkingLevel !== original.worker.thinkingLevel);
    const lacking = other ? unable(agentIn(from, worker), false) : undefined;
    const found = { ...check(basics), ...(lacking && { worker: lacking }) };
    report(found);
    if (Object.keys(found).length) return;
    const title = basics.title.trim();
    const goal = basics.goal.trim();
    const folders = basics.folders.map((id) => (source.forMachine ? splitId(id)!.id : id));
    const moved =
      folders.length !== original.folders.length ||
      folders.some((id, i) => id !== original.folders[i]);
    const changes = {
      ...(title !== original.title.trim() && { title }),
      ...(basics.icon !== original.icon && { icon: basics.icon }),
      ...(goal !== original.goal.trim() && { goal }),
      ...(moved && { folders }),
      ...(maxSessions !== original.maxSessions && { maxSessions }),
      ...(endless !== original.endless && { endless }),
      ...(other && worker && { worker }),
    };
    const keys = Object.keys(changes) as (keyof typeof changes)[];
    if (!keys.length) return onClose();
    const ifUnchanged = Object.fromEntries(keys.map((key) => [key, original[key]]));
    const saved = await call("missions.update", { id: mission.id, ...changes, ifUnchanged });
    if (saved) onClose();
  }
  return (
    <Dialog
      open
      size="large"
      title="Change the project"
      finalFocus={finalFocus}
      onOpenChange={(next) => !next && onClose()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
        <BasicFields
          value={basics}
          projects={projects}
          problems={problems}
          onChange={(next) => setBasics((before) => ({ ...before, ...next }))}
        />
        <div className="flex flex-col gap-2">
          <WorkFields
            value={work}
            from={from}
            error={problems.worker}
            onChange={(next) => setWork((before) => ({ ...before, ...next }))}
          />
        </div>
        <Failure>{failure}</Failure>
      </fieldset>
    </Dialog>
  );
}
