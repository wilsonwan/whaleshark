import { missionLimits } from "@whaleshark/protocol";
import { useSettings } from "./context";
import { AskForChange } from "./AskForChange";
import { LongText } from "./LongText";
import { MemoryFile } from "./MemoryFile";
import { MemoryFiles } from "./MemoryFiles";
import { Block, Row } from "./Row";
import { saveMission, useField } from "./saving";
import { Switch } from "../../ui/Switch";

export function Memory() {
  const { file } = useSettings();
  if (file !== undefined) return <MemoryFile key={file} name={file} />;
  return (
    <>
      <GoalBlock />
      <Block title="What the coordinator remembers">
        <MemoryFiles />
      </Block>
      <AskForChange />
    </>
  );
}

const meant = (text: string) => (text.trim() ? text : undefined);

function GoalBlock() {
  const { project, detail, locked, goTo } = useSettings();
  const { goal, standIn } = detail.mission;
  const hasNone = !!standIn?.includes("goal");
  const { value, failure, choose } = useField("endless");
  return (
    <>
      <Block
        title="Goal"
        note={
          <>
            What should be true at the end. How the work is done belongs in{" "}
            <button
              type="button"
              className="rounded-mark text-accent hover:underline"
              onClick={() => goTo({ section: "general", part: "rules" })}
            >
              the rules
            </button>
            .
          </>
        }
      >
        <LongText
          name="goal"
          label="Goal"
          part="goal"
          text={hasNone ? "" : goal}
          limit={missionLimits.goal}
          placeholder="For example: Five friends use the app for a week without help."
          clean={meant}
          whenEmptied={
            hasNone ? undefined : "A goal cannot be taken away again, so the old one is back."
          }
          save={(text) => saveMission(project, { goal: text }, { goal })}
        />
      </Block>
      <Row
        label="Has no end"
        hint={
          hasNone
            ? "Without a goal it goes on until you archive it."
            : "It goes on until you archive it, also when the goal is reached."
        }
        failure={failure}
      >
        {(id, hint) => (
          <Switch
            aria-labelledby={id}
            aria-describedby={hint}
            checked={value || hasNone}
            disabled={locked !== undefined || hasNone}
            onCheckedChange={choose}
          />
        )}
      </Row>
    </>
  );
}
