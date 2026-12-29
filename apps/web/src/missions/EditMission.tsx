import { useOrderedFolders } from "../folder-pins";
import type { Mission } from "@whaleshark/protocol";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { splitId, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useCall } from "./act";
import { AddContext, noContext, type Context } from "./AddContext";
import { agentIn, unable, useStartingAgent } from "./AgentLine";
import {
  check,
  focusProblem,
  GoalField,
  NameField,
  without,
  type Field,
  type Problems,
} from "./Fields";
import type { Look } from "./IconPicker";
import { Failure } from "./rows";
import type { Missions } from "../sessions";
import { WorkFields, type Work } from "./WorkFields";

export function EditMission({
  store,
  mission,
  addsContext = false,
  finalFocus,
  onClose,
}: {
  store: Missions;
  mission: Mission;
  /** Opens the menu of what can be added to the context. */
  addsContext?: boolean | undefined;
  finalFocus?: () => HTMLElement | true;
  onClose: () => void;
}) {
  const source = useSource();
  const machine = source.machineId;
  const rows =
    useOrderedFolders()?.projects.filter((row) => !source.forMachine || row.machine === machine) ??
    [];
  const projects = rows.filter((row) => !row.withoutFolder);
  const from = useStartingAgent();
  const [original] = useState(mission);
  const whole = (id: string) => (source.forMachine ? `${machine}/${id}` : id);
  const hasStandInGoal = original.standIn?.includes("goal") ?? false;
  const [isPrivate] = useState(() => {
    const ids = new Set(rows.filter((row) => row.withoutFolder).map(({ id }) => id));
    return (id: string, at: number) =>
      ids.has(whole(id)) || (at === 0 && !!original.standIn?.includes("folder"));
  });
  const ownFolders = original.folders.filter((id, at) => !isPrivate(id, at));
  const privateFolder = original.folders.find(isPrivate);
  const [title, setTitle] = useState(mission.title);
  const [look, setLook] = useState<Look>({ icon: mission.icon, color: mission.color ?? "" });
  const [goal, setGoal] = useState(hasStandInGoal ? "" : mission.goal);
  const [context, setContext] = useState<Context>({
    ...noContext,
    folders: ownFolders.map(whole),
  });
  const [work, setWork] = useState<Work>({
    worker: mission.worker,
    maxSessions: mission.maxSessions,
    endless: mission.endless,
  });
  const [problems, report] = useState<Problems>({});
  const form = useRef<HTMLFieldSetElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const { busy, failure, call } = useCall(store);
  const needsGoal = !hasStandInGoal;
  const needsFolder = privateFolder === undefined;
  const hasGoal = goal.trim() !== "";
  const solved = (field: Field) => report((before) => without(before, field));

  async function save() {
    const { worker, maxSessions, endless } = work;
    const other =
      worker &&
      (worker.agent !== original.worker.agent ||
        worker.model !== original.worker.model ||
        worker.thinkingLevel !== original.worker.thinkingLevel);
    const lacking = other ? unable(agentIn(from, worker), false) : undefined;
    const found: Problems = {
      ...check(
        { title, goal, folders: context.folders },
        { goal: needsGoal, folder: needsFolder && !context.clones.length },
      ),
      ...(context.clones.length > 0 && {
        clones: "Wait until it is here, or take it out of the list.",
      }),
      ...(lacking && { worker: lacking }),
    };
    if (Object.keys(found).length) {
      flushSync(() => report(found));
      return focusProblem(form.current, found);
    }
    const name = title.trim();
    const aim = goal.trim();
    const folders = context.folders.map((id) => (source.forMachine ? splitId(id)!.id : id));
    const moved =
      folders.length !== ownFolders.length || folders.some((id, i) => id !== ownFolders[i]);
    const changes = {
      ...(name !== original.title.trim() && { title: name }),
      ...(look.icon !== original.icon && { icon: look.icon }),
      ...(look.color !== (original.color ?? "") && { color: look.color }),
      ...(hasGoal && (hasStandInGoal || aim !== original.goal.trim()) && { goal: aim }),
      ...(moved && { folders: folders.length ? folders : [privateFolder!] }),
      ...(maxSessions !== original.maxSessions && { maxSessions }),
      ...(hasGoal && endless !== original.endless && { endless }),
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
      initialFocus={titleField}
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
      <fieldset ref={form} disabled={busy} className="flex min-w-0 flex-col gap-4">
        <NameField
          title={title}
          look={look}
          fieldRef={titleField}
          hasColours={store.snapshot().hasLooks}
          error={problems.title}
          onTitle={(next) => {
            setTitle(next);
            solved("title");
          }}
          onLook={(next) => setLook((before) => ({ ...before, ...next }))}
        />
        <GoalField
          goal={goal}
          isOptional={!needsGoal}
          error={problems.goal}
          onGoal={(next) => {
            setGoal(next);
            solved("goal");
          }}
        />
        <AddContext
          value={context}
          projects={projects}
          error={problems.folders}
          cloneError={problems.clones}
          isOptional={!needsFolder}
          beginsOpen={addsContext}
          onChange={(change) => {
            setContext(change);
            report((before) => without(without(before, "folders"), "clones"));
          }}
        />
        <div className="flex flex-col gap-2">
          <WorkFields
            value={work}
            hasGoal={hasGoal}
            from={from}
            error={problems.worker}
            onChange={(next) => {
              setWork((before) => ({ ...before, ...next }));
              if (next.worker) solved("worker");
            }}
          />
        </div>
        <Failure>{failure}</Failure>
      </fieldset>
    </Dialog>
  );
}
