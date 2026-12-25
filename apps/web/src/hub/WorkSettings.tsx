import { maxAgentsAtOnce, type ShareTurn } from "@whaleshark/protocol";
import { modeName, permissionModes, type PermissionMode } from "../permissions";
import { SettingsRow } from "../settings";
import { Select, type SelectItem } from "../ui/Select";
import { Stepper } from "../ui/Stepper";
import { Switch } from "../ui/Switch";
import type { LinkSettings } from "./linked-computers";
import type { LinkedPlace } from "./linked-words";

const turns: SelectItem<ShareTurn>[] = [
  { value: "prefer", label: "Prefer" },
  { value: "normal", label: "Normal" },
  { value: "less", label: "Less often" },
  { value: "never", label: "Never by itself" },
];

const asThere = "as-there";
const mosts: SelectItem<PermissionMode | typeof asThere>[] = [
  { value: asThere, label: "The same as at home" },
  ...permissionModes.map((mode) => ({ value: mode, label: `At most: ${modeName(mode)}` })),
];

interface WorkSettingsProps {
  /** The id of the name of the computer. */
  heading: string;
  name: string;
  place: Required<Pick<LinkedPlace, "settings" | "switches">>;
  onChange: (change: LinkSettings) => void;
}

/** How a computer shares its work, and how much of the work of others it takes. */
export function WorkSettings({
  heading,
  name,
  place: {
    settings: { shares, turn, atOnce, most },
    switches,
  },
  onChange,
}: WorkSettingsProps) {
  const agents = atOnce.chosen ?? atOnce.bySize;
  const isPicked = switches.takes.isOn || (switches.uses.isOn && shares);
  return (
    <>
      {switches.takes.isOn ? (
        <SettingsRow
          name="Permissions of that work"
          control={(id) => (
            <Select
              aria-labelledby={`${heading} ${id}`}
              className="w-auto"
              items={mosts}
              value={most ?? asThere}
              onValueChange={(value) => onChange({ most: value === asThere ? null : value })}
            />
          )}
        />
      ) : null}
      {switches.uses.isOn ? (
        <SettingsRow
          name="Share the work"
          description="An agent may leave it open where new work goes. The computer with the most room then gets it."
          control={(id) => (
            <Switch
              aria-labelledby={`${heading} ${id}`}
              checked={shares}
              onCheckedChange={(isOn) => onChange({ shares: isOn })}
            />
          )}
        />
      ) : null}
      {isPicked ? (
        <>
          <SettingsRow
            name="Gets shared work"
            control={(id) => (
              <Select
                aria-labelledby={`${heading} ${id}`}
                className="w-auto"
                items={turns}
                value={turn}
                onValueChange={(value) => onChange({ turn: value })}
              />
            )}
          />
          {turn === "never" ? null : (
            <SettingsRow
              name="Agents at once"
              description="With this many at work, it gets no more shared work."
              control={() => (
                <Stepper
                  name={`${name}: agents at once`}
                  text={String(agents)}
                  smaller={agents > 1 ? agents - 1 : undefined}
                  larger={agents < maxAgentsAtOnce ? agents + 1 : undefined}
                  onValueChange={(value) => onChange({ atOnce: value })}
                  onReset={
                    atOnce.chosen === undefined ? undefined : () => onChange({ atOnce: null })
                  }
                />
              )}
            />
          )}
        </>
      ) : null}
    </>
  );
}
