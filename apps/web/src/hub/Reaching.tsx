import { useMinuteClock } from "../sessions";
import { useState } from "react";
import { useMachines } from "../machines";
import { SettingsGroup, SettingsRow } from "../settings";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import type { HubComputers, HubPicture } from "./computers";
import { useChosenHub } from "./context";
import { EndsWay } from "./EndsWay";
import { endsWay, reachedPlaces, throughHub, type ReachedPlace } from "./words";
import { UpdateOf } from "../connection";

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
  const { machines } = useMachines();
  const [ending, setEnding] = useState<{ title: string; text: string; end: () => void }>();
  const { reach } = useChosenHub(hub);
  const isOld = picture.states.has(computer) && !picture.withReach.has(computer);
  const now = useMinuteClock();
  const places = reach.isUsed
    ? reachedPlaces(computer, hub.known(), picture, reach.leftOut, now)
    : undefined;
  const endOnce = (title: string, text: string | undefined, end: () => void) =>
    text === undefined ? end() : setEnding({ title, text, end });
  return (
    <SettingsGroup title="When a computer cannot be reached directly">
      <SettingsRow
        name={name}
        description={
          isOld
            ? "The server on the hub is too old for this"
            : "The SSH server of each computer can then be reached from the hub"
        }
        control={(id) => (
          <Switch
            aria-labelledby={id}
            checked={reach.isOn}
            disabled={isOld && !reach.isOn}
            onCheckedChange={(isOn) =>
              isOn
                ? hub.letReach(true)
                : endOnce("Switch this off?", endsWay(throughHub(machines)), () =>
                    hub.letReach(false),
                  )
            }
          />
        )}
      />
      {isOld ? <UpdateOf computer={computer} className="px-3.5 pb-1.5" /> : null}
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
          onChange={(isOn) =>
            isOn
              ? hub.leaveOut(place.computer, false)
              : endOnce(
                  `Leave out ${place.name}?`,
                  endsWay(throughHub(machines, place.computer)),
                  () => hub.leaveOut(place.computer, true),
                )
          }
        />
      ))}
      {ending ? (
        <EndsWay
          title={ending.title}
          text={ending.text}
          action="Switch off"
          onConfirm={ending.end}
          onClose={() => setEnding(undefined)}
        />
      ) : null}
    </SettingsGroup>
  );
}

function PlaceRow({
  place: { computer, name, text, isOn, isOld },
  onChange,
}: {
  place: ReachedPlace;
  onChange: (isOn: boolean) => void;
}) {
  return (
    <SettingsRow
      name={name}
      description={text}
      note={isOld ? <UpdateOf computer={computer} /> : undefined}
      control={(id) =>
        isOn === undefined ? null : (
          <Switch aria-labelledby={id} checked={isOn} onCheckedChange={onChange} />
        )
      }
    />
  );
}
