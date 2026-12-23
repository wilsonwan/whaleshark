import { useMachines } from "../machines";
import { SettingsGroup, SettingsRow } from "../settings";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import type { HubComputers, HubPicture } from "./computers";
import { useChosenHub } from "./context";
import { reachedPlaces, type ReachedPlace } from "./words";

const name = "Reach my computers through the hub";

/** Whether devices reach the computers through the hub, and which of them. */
export function Reaching({
  hub,
  computer,
  picture,
}: {
  hub: HubComputers;
  computer: string;
  picture: HubPicture;
}) {
  useMachines();
  const { reach } = useChosenHub(hub);
  const isOld = picture.states.has(computer) && !picture.withReach.has(computer);
  const places = reach.isUsed
    ? reachedPlaces(computer, hub.known(), picture, reach.leftOut)
    : undefined;
  return (
    <SettingsGroup title="When a computer cannot be reached directly">
      <SettingsRow
        name={name}
        description={
          isOld
            ? "Update the server on the hub first"
            : "The SSH server of each computer can then be reached from the hub"
        }
        control={(id) => (
          <Switch
            aria-labelledby={id}
            checked={reach.isOn}
            disabled={isOld && !reach.isOn}
            onCheckedChange={(isOn) => hub.letReach(isOn)}
          />
        )}
      />
      {reach.isOn && !reach.isUsed ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5">
          <span className="text-small text-muted">
            It was switched on on another of your devices. This app does not use it yet.
          </span>
          <Button onClick={() => hub.letReach(true)}>Use it in this app</Button>
        </div>
      ) : null}
      {places?.map((place) => (
        <PlaceRow
          key={place.computer}
          place={place}
          onChange={(isOn) => hub.leaveOut(place.computer, !isOn)}
        />
      ))}
    </SettingsGroup>
  );
}

function PlaceRow({
  place: { name, text, isOn },
  onChange,
}: {
  place: ReachedPlace;
  onChange: (isOn: boolean) => void;
}) {
  return (
    <SettingsRow
      name={name}
      description={text}
      control={(id) =>
        isOn === undefined ? null : (
          <Switch aria-labelledby={id} checked={isOn} onCheckedChange={onChange} />
        )
      }
    />
  );
}
