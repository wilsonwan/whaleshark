import { SettingsGroup } from "../settings";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { countedWords, type ChoiceComputer } from "./choice";
import { SourcesSwitch } from "./SourcesSwitch";

/** Says which agents are read outside Whaleshark, and leads to the switches for that. */
export function Counted({
  computers,
  filter,
  several,
}: {
  computers: readonly ChoiceComputer[];
  filter?: { agent: string; name: string };
  /** Whether the page has several computers, so that each is named. */
  several: boolean;
}) {
  const words = countedWords(computers, filter);
  if (!words) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-muted">
      <p className="wrap-anywhere">{words}</p>
      <Dialog
        trigger={
          <Button size="small" variant="quiet" aria-label="Change what is read outside Whaleshark">
            Change
          </Button>
        }
        title="Usage outside Whaleshark"
        description="Choose what Whaleshark may read from the agents. Sessions in Whaleshark always count."
      >
        <div className="flex flex-col gap-4 px-0.5">
          {computers
            .filter(({ sources }) => sources.length > 0)
            .map(({ id, name, sources, answers }) => (
              <SettingsGroup
                key={id}
                {...(several ? { title: name } : { label: "Usage outside Whaleshark" })}
              >
                {sources.map((source) => (
                  <SourcesSwitch
                    key={source.agent}
                    of={source}
                    answers={answers}
                    machine={id}
                    among
                  />
                ))}
              </SettingsGroup>
            ))}
        </div>
      </Dialog>
    </div>
  );
}
