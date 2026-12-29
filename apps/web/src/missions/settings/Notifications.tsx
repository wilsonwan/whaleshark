import { openSettings } from "../../shell";
import { Button } from "../../ui/Button";
import { RadioGroup } from "../../ui/RadioGroup";
import { chooseNotices } from "../acts";
import { noticeLevels } from "../NoticeMenu";
import { Failure } from "../rows";
import { useSettings } from "./context";
import { Block } from "./Row";
import { useChoice } from "./saving";

const options = noticeLevels.map(({ value, label, detail }) => ({
  value,
  label,
  description: detail,
}));

export function Notifications() {
  const { project, detail, locked } = useSettings();
  const { value, failure, choose } = useChoice(detail.mission.notify, async (level) => {
    const known = noticeLevels.find(({ value }) => value === level);
    const problem = known && (await chooseNotices(project, known.value));
    return problem ? { failure: problem } : undefined;
  });
  return (
    <>
      <Block title="How much this project notifies" note="On every device that uses this computer.">
        {value === undefined ? (
          <p className="text-small text-muted">
            Whaleshark on its computer is too old to choose this for one project.
          </p>
        ) : (
          <RadioGroup
            aria-label="How much this project notifies"
            options={options}
            value={noticeLevels.find((level) => level.value === value)?.value ?? null}
            disabled={locked === "away"}
            onValueChange={choose}
          />
        )}
        <Failure>{failure}</Failure>
      </Block>
      <Block
        title="This device"
        note="Sounds and system notifications are chosen for all sessions."
      >
        <Button className="self-start" onClick={() => openSettings("notifications")}>
          Open the settings for notifications
        </Button>
      </Block>
    </>
  );
}
