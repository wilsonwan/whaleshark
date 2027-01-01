import { maxAgentsAtOnce, type ShareTurn } from "@whaleshark/protocol";
import { modeName, permissionModes, type PermissionMode } from "../permissions";
import { CompareSetting, SettingsRow, type Compared } from "../settings";
import { Select, type SelectItem } from "../ui/Select";
import { Stepper } from "../ui/Stepper";
import { Switch } from "../ui/Switch";
import type { HubPicture } from "./computers";
import {
  switchKey,
  type LinkSettings,
  type WorkChange,
  type LinkedPicture,
  type LinkedComputers,
} from "./linked-computers";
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
          description="New work goes to the computer with the most room, unless you or an agent name one."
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
              description={`${countSource(atOnce)}. With this many at work, it gets no more shared work.`}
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

function countSource(limit: { chosen?: number | undefined; bySize: number }) {
  return limit.chosen === undefined ? "Based on size" : `Chosen · ${limit.bySize} based on size`;
}

export function CompareWork({
  places,
  linked,
  links,
  hub,
  picture,
}: {
  places: LinkedPlace[];
  linked: LinkedComputers;
  links: LinkedPicture;
  hub: string;
  picture: HubPicture;
}) {
  function computers<V>(
    setting: "shares" | "turn" | "atOnce",
    read: (settings: NonNullable<LinkedPlace["settings"]>) => V,
    change: (value: V) => WorkChange,
  ): Compared<V>[] {
    return places.map<Compared<V>>(({ computer: id, name, settings, text }) => {
      const computer = { id, name };
      const state = links.states.get(id);
      if (text) return { ...computer, reason: text };
      if (!settings || !state) return { ...computer, reason: "Server too old" };
      if (picture.states.get(id)?.hub !== hub)
        return { ...computer, reason: "Waiting to join the hub" };
      if (
        links.off.some((one) => one.computer === id) ||
        links.switching.has(switchKey(id, "takes")) ||
        links.switching.has(switchKey(id, "uses"))
      )
        return { ...computer, reason: "Work access is changing" };
      if (setting === "shares" ? !state.uses : !(state.takes || (state.uses && settings.shares)))
        return {
          ...computer,
          reason: setting === "shares" ? "Cannot use other computers" : "Does not take shared work",
        };
      if (setting === "atOnce" && settings.turn === "never")
        return { ...computer, reason: "Never chosen automatically" };
      return {
        ...computer,
        value: read(settings),
        ...(setting === "atOnce" && { detail: countSource(settings.atOnce) }),
        save: (value) => linked.copySetting(id, state, change(value)),
      };
    });
  }
  return (
    <>
      <CompareSetting
        name="Share the work"
        computers={computers(
          "shares",
          (s) => s.shares,
          (shares) => ({ shares }),
        )}
        show={(v) => (v ? "On" : "Off")}
      />
      <CompareSetting
        name="Gets shared work"
        computers={computers(
          "turn",
          (s) => s.turn,
          (turn) => ({ turn }),
        )}
        show={(v) => turns.find((item) => item.value === v)!.label}
      />
      <CompareSetting
        name="Agents at once"
        computers={computers(
          "atOnce",
          ({ atOnce }) => atOnce.chosen ?? atOnce.bySize,
          (atOnce) => ({ atOnce }),
        )}
        show={String}
      />
    </>
  );
}
