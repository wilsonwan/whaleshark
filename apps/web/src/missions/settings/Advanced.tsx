import { useRef } from "react";
import { momentText } from "../../sessions";
import { Button } from "../../ui/Button";
import { pause } from "../acts";
import { useSettings } from "./context";
import { Restart } from "./Restart";
import { Row } from "./Row";
import { useChoice } from "./saving";

export function Advanced() {
  return (
    <>
      <Pause />
      <Restart />
    </>
  );
}

function Pause() {
  const { project, detail, locked } = useSettings();
  const { pausedAt } = detail.mission;
  const button = useRef<HTMLButtonElement>(null);
  const { value, failure, isSaving, choose } = useChoice(!!pausedAt, async (paused) => {
    const problem = await pause(project, paused);
    return problem ? { failure: problem } : undefined;
  });
  return (
    <Row
      label="Pause the project"
      hint={
        pausedAt
          ? `Paused since ${momentText(pausedAt, Date.now())}`
          : "All its sessions stop at once, and nothing new starts until you resume. Nothing is lost."
      }
      failure={failure}
    >
      {(_, hint) => (
        <Button
          ref={button}
          aria-describedby={hint}
          disabled={locked !== undefined || isSaving}
          focusableWhenDisabled
          onClick={() => choose(!value)}
        >
          {pausedAt ? "Resume" : "Pause"}
        </Button>
      )}
    </Row>
  );
}
