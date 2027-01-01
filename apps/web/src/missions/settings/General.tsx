import { missionLimits } from "@whaleshark/protocol";
import { useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../../ui/Button";
import { Popover } from "../../ui/Popover";
import { Stepper } from "../../ui/Stepper";
import { Switch } from "../../ui/Switch";
import { archive } from "../acts";
import { useStartingAgent } from "../AgentLine";
import { MissionIcon } from "../Icon";
import { LookFields } from "../LookFields";
import { ArchiveQuestion } from "../ProjectLayer";
import { useSettings } from "./context";
import { LongText } from "./LongText";
import { CoordinatorRow, WorkerRow } from "./ModelRows";
import { NameField } from "./NameField";
import { Row } from "./Row";
import { saveMission, useField } from "./saving";

export function General() {
  const { project, detail, locked } = useSettings();
  const from = useStartingAgent("project-settings", project.coordinator?.project);
  const { rules, continueAfterLimit, projectMessages } = detail.mission;
  const { icon, color } = project.data;
  const { hasMessages } = useSyncExternalStore(project.store.subscribe, project.store.missions);
  const [isChoosing, setChoosing] = useState(false);
  return (
    <>
      <Row label="Name">{(id) => <NameField labelledBy={id} />}</Row>
      <Row label="Icon and colour">
        {(id) => (
          <Popover
            label="Icon and colour"
            side="bottom"
            align="end"
            open={isChoosing && locked === undefined}
            onOpenChange={setChoosing}
            trigger={
              <Button
                icon={<MissionIcon icon={icon} color={color} />}
                aria-describedby={id}
                disabled={locked !== undefined}
                focusableWhenDisabled
              >
                Choose
              </Button>
            }
          >
            <LookFields store={project.store} row={project} />
          </Popover>
        )}
      </Row>
      <Row
        label="Rules"
        hint="The coordinator and every thread follow them. Threads at work hear of a change."
        isStacked
      >
        {(_, hint) => (
          <LongText
            name="rules"
            label="Rules"
            describedBy={hint}
            part="rules"
            text={rules}
            limit={missionLimits.rules}
            placeholder="Write here how the project should work."
            save={(text, expected) => saveMission(project, { rules: text }, { rules: expected })}
          />
        )}
      </Row>
      <CoordinatorRow from={from} />
      <WorkerRow from={from} />
      <AtOnceRow />
      {continueAfterLimit !== undefined && (
        <SwitchRow
          field="continueAfterLimit"
          label="Go on after a usage limit"
          hint="Threads that reach a limit of your plan wait, and go on by themselves when it ends."
        />
      )}
      {hasMessages && projectMessages !== undefined && (
        <SwitchRow
          field="projectMessages"
          label="Messages with other projects"
          hint="You are asked before a message is sent. Turning this off also forgets what you always allowed."
        />
      )}
      {locked !== "archived" && <ArchiveRow />}
    </>
  );
}

function AtOnceRow() {
  const { locked } = useSettings();
  const { value, failure, choose } = useField("maxSessions");
  const isOff = locked !== undefined;
  return (
    <Row label="Threads at once" hint="More of them wait until one ends." failure={failure}>
      {() => (
        <Stepper
          name="Threads at once"
          text={String(value)}
          smaller={!isOff && value > 1 ? value - 1 : undefined}
          larger={!isOff && value < missionLimits.sessions ? value + 1 : undefined}
          onValueChange={choose}
        />
      )}
    </Row>
  );
}

function SwitchRow({
  field,
  label,
  hint,
}: {
  field: "continueAfterLimit" | "projectMessages";
  label: string;
  hint: string;
}) {
  const { locked } = useSettings();
  const { value, failure, choose } = useField(field);
  return (
    <Row label={label} hint={hint} failure={failure}>
      {(id, hint) => (
        <Switch
          aria-labelledby={id}
          aria-describedby={hint}
          checked={value ?? false}
          disabled={locked !== undefined}
          onCheckedChange={choose}
        />
      )}
    </Row>
  );
}

function ArchiveRow() {
  const { project, locked } = useSettings();
  const [isAsking, setAsking] = useState(false);
  const [failure, setFailure] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  return (
    <Row
      label="Archive"
      hint="Its sessions stop, and it leaves the list. Nothing is deleted."
      failure={failure}
    >
      {() => (
        <>
          <Button
            ref={button}
            disabled={locked !== undefined || project.isBusy}
            focusableWhenDisabled
            onClick={() => setAsking(true)}
          >
            Archive the project
          </Button>
          {isAsking && (
            <ArchiveQuestion
              title={project.data.title}
              finalFocus={() => button.current ?? true}
              onArchive={() => {
                setFailure("");
                void archive(project, true).then(setFailure);
              }}
              onClose={() => setAsking(false)}
            />
          )}
        </>
      )}
    </Row>
  );
}
