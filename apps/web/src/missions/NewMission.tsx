import { useOrderedFolders } from "../folder-pins";
import {
  defaultMissionRules,
  defaultMissionSessions,
  missionLimits,
  type MissionAgent,
} from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useId, useRef, useState } from "react";
import { showView } from "../history";
import { isPermissionMode, modeItems, type PermissionMode } from "../permissions";
import { FieldError, Line } from "../schedules";
import { SourceProvider, splitId, useSource, useSourceState } from "../sessions";
import { Button } from "../ui/Button";
import { cx, fieldLook } from "../ui/classes";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Select";
import { useCall } from "./act";
import { agentIn, AgentLine, coordinatorProblem, unable, useStartingAgent } from "./AgentLine";
import { BasicFields, check, type Basics, type Problems } from "./Fields";
import { Failure } from "./rows";
import { WorkFields, type Work } from "./WorkFields";

function useDraft() {
  const [basics, setBasics] = useState<Basics>({ title: "", icon: "", goal: "", folders: [] });
  const [work, setWork] = useState<Work>({
    worker: null,
    maxSessions: defaultMissionSessions,
    endless: false,
  });
  const [rules, setRules] = useState(defaultMissionRules);
  const [more, setMore] = useState(false);
  return { basics, setBasics, work, setWork, rules, setRules, more, setMore };
}

export function NewMission({
  machine,
  onComputer,
  machines,
  onClose,
}: {
  machine: string;
  onComputer: (machine: string) => void;
  /** The computers that can have a project. */
  machines: readonly string[];
  onClose: () => void;
}) {
  const source = useSource();
  const draft = useDraft();
  const known = useSourceState()?.machines ?? [];
  const computers = machines.includes(machine) ? machines : [machine, ...machines];
  const scope = source.forMachine?.(machine) ?? source;
  return (
    <SourceProvider source={scope}>
      <NewMissionDialog
        key={machine}
        machine={machine}
        computers={
          computers.length > 1
            ? computers.map((id) => ({
                value: id,
                label: known.find((one) => one.id === id)?.name ?? id,
              }))
            : []
        }
        draft={draft}
        onComputer={(id) => {
          draft.setBasics({ ...draft.basics, folders: [] });
          draft.setWork({ ...draft.work, worker: null });
          onComputer(id);
        }}
        onClose={onClose}
      />
    </SourceProvider>
  );
}

function NewMissionDialog({
  draft,
  machine,
  computers,
  onComputer,
  onClose,
}: {
  machine: string;
  draft: ReturnType<typeof useDraft>;
  computers: { value: string; label: string }[];
  onComputer: (machine: string) => void;
  onClose: () => void;
}) {
  const source = useSource();
  const state = useOrderedFolders();
  const projects =
    state?.projects.filter(
      (row) => !row.withoutFolder && (!source.forMachine || row.machine === machine),
    ) ?? [];
  const from = useStartingAgent();
  const { basics, setBasics, work, setWork, rules, setRules, more, setMore } = draft;
  const [coordinator, setCoordinator] = useState<MissionAgent | null>(null);
  const [mode, setMode] = useState<PermissionMode>();
  const [problems, report] = useState<Problems>({});
  const moreId = useId();
  const titleField = useRef<HTMLInputElement>(null);
  const store = source.missions;
  const snapshot = store?.snapshot();
  const { busy, failure, call } = useCall(store);
  const only = projects.length === 1 ? [projects[0]!.id] : [];
  const folders = basics.folders.length ? basics.folders : only;
  const leads = coordinator ?? from.starting;
  const works = work.worker ?? from.starting;
  const leader = agentIn(from, leads);
  const tooLong = Array.from(rules).length > missionLimits.rules;
  async function start() {
    const lacking = {
      coordinator: coordinatorProblem(
        leader,
        mode,
        projects.find((project) => project.id === folders[0])?.startMode ??
          state?.settings?.defaultPermissionMode ??
          null,
      ),
      worker: unable(agentIn(from, works), false),
    };
    const found: Problems = {
      ...check({ ...basics, folders }),
      ...(lacking.coordinator && { coordinator: lacking.coordinator }),
      ...(lacking.worker && { worker: lacking.worker }),
    };
    report(found);
    if (found.coordinator || found.worker || tooLong) setMore(true);
    if (Object.keys(found).length || tooLong || !leads || !works) return;
    const made = await call("missions.create", {
      title: basics.title.trim(),
      icon: basics.icon,
      goal: basics.goal.trim(),
      endless: work.endless,
      folders: folders.map((id) => (source.forMachine ? splitId(id)!.id : id)),
      coordinator: leads,
      worker: works,
      maxSessions: work.maxSessions,
      rules,
      ...(mode && { mode }),
    });
    if (!made) return;
    onClose();
    showView({ kind: "mission", machine, id: made.mission.id });
  }
  return (
    <Dialog
      open
      size="large"
      title="New project"
      initialFocus={titleField}
      onOpenChange={(next) => !next && onClose()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || snapshot?.connection === undefined || !snapshot.supported}
            onClick={() => void start()}
          >
            Start
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
        {computers.length > 0 && (
          <Line label="Computer">
            <Select
              aria-label="Computer"
              className="w-auto! max-w-72!"
              items={computers}
              value={machine}
              onValueChange={onComputer}
            />
          </Line>
        )}
        <BasicFields
          value={{ ...basics, folders }}
          projects={projects}
          problems={problems}
          titleRef={titleField}
          onChange={(next) => setBasics((before) => ({ ...before, folders, ...next }))}
        />
        <button
          type="button"
          aria-expanded={more}
          aria-controls={moreId}
          className="flex items-center gap-1.5 self-start text-muted hover:text-primary"
          onClick={() => setMore(!more)}
        >
          Models, limits and rules
          <ChevronRight
            aria-hidden
            className={cx("size-4 stroke-[1.75] transition-transform", more && "rotate-90")}
          />
        </button>
        <div id={moreId} hidden={!more} className={more ? "flex flex-col gap-2" : undefined}>
          <AgentLine
            label="Model of the coordinator"
            hint={
              leader?.tools && (leader.id === "grok" || leader.id === "copilot")
                ? "Project tools are available once the agent confirms its permissions."
                : undefined
            }
            from={from}
            value={leads}
            error={problems.coordinator}
            onChange={(next) => {
              setCoordinator(next);
              report(({ coordinator: _, ...rest }) => rest);
            }}
          />
          <WorkFields
            value={{ ...work, worker: works }}
            from={from}
            error={problems.worker}
            onChange={(next) => setWork((before) => ({ ...before, ...next }))}
          />
          <Line label="Permissions" hint="No session of it may do more">
            <Select
              aria-label="Permissions"
              className="w-auto! max-w-72!"
              items={[{ value: "", label: "Default" }, ...modeItems(leader?.modes ?? [])]}
              value={mode ?? ""}
              onValueChange={(next) => {
                setMode(isPermissionMode(next) ? next : undefined);
                report(({ coordinator: _, ...rest }) => rest);
              }}
            />
          </Line>
          <label className="flex flex-col gap-1.5">
            Rules
            <textarea
              className={cx(
                fieldLook,
                "field-sizing-content max-h-80 min-h-28 w-full resize-y px-3 py-2",
              )}
              value={rules}
              onChange={(event) => setRules(event.target.value)}
            />
          </label>
          <FieldError error={tooLong ? "The rules are too long." : undefined} />
        </div>
        <Failure>{failure}</Failure>
      </fieldset>
    </Dialog>
  );
}
