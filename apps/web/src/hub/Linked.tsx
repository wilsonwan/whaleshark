import { useId } from "react";
import { UpdateOf } from "../connection";
import { SettingsGroup, SettingsRow } from "../settings";
import { Button } from "../ui/Button";
import { Command } from "../ui/Command";
import { Switch } from "../ui/Switch";
import type { HubComputers, HubPicture } from "./computers";
import { useLinked, useLinkedPicture } from "./context";
import type { LinkedComputers } from "./linked-computers";
import { linkSwitches } from "./linked-notes";
import { CompareWork, WorkSettings } from "./WorkSettings";
import { linkedPlaces, type LinkedPlace, type LinkedProblem } from "./linked-words";

const labels = {
  uses: "Its agents may use my other computers",
  takes: "Takes work from my other computers",
};

interface LinkedProps {
  hub: HubComputers;
  computer: string;
  picture: HubPicture;
}

/** Whether the agents of each computer may work on the others. */
export function Linked(props: LinkedProps) {
  const linked = useLinked();
  return linked ? <Places {...props} linked={linked} /> : null;
}

function Places({ hub, computer, picture, linked }: LinkedProps & { linked: LinkedComputers }) {
  const links = useLinkedPicture(linked);
  const places = linkedPlaces(
    computer,
    hub.nameOf(computer) ?? "The hub",
    hub.known(),
    picture,
    links,
  );
  return (
    <SettingsGroup title="Work on other computers">
      {places.length > 1 && (
        <CompareWork
          key={computer}
          places={places}
          linked={linked}
          links={links}
          hub={computer}
          picture={picture}
        />
      )}
      <div className="flex flex-col gap-3">
        {places.map((place) => (
          <LinkedRow key={place.computer} place={place} linked={linked} />
        ))}
      </div>
    </SettingsGroup>
  );
}

function LinkedRow({
  place: { computer, name, text, isOld, switches, settings, unconfirmed, lines, problems },
  linked,
}: {
  place: LinkedPlace;
  linked: LinkedComputers;
}) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="flex flex-col">
      <div className="flex flex-wrap items-baseline gap-x-2 px-3.5 pt-1.5 wrap-anywhere">
        <h4 id={heading} className="text-ui font-semibold">
          {name}
        </h4>
        {text ? <span className="text-small text-muted">{text}</span> : null}
      </div>
      {isOld ? <UpdateOf computer={computer} className="px-3.5 py-1.5" /> : null}
      {switches
        ? linkSwitches.map((which) => (
            <SettingsRow
              key={which}
              name={labels[which]}
              control={(id) => (
                <Switch
                  aria-labelledby={`${heading} ${id}`}
                  checked={switches[which].isOn}
                  disabled={!switches[which].canChange}
                  onCheckedChange={(isOn) => void linked.press(computer, which, isOn)}
                />
              )}
            />
          ))
        : null}
      {switches && settings ? (
        <WorkSettings
          heading={heading}
          name={name}
          place={{ switches, settings }}
          onChange={(change) => void linked.set(computer, change)}
        />
      ) : null}
      {lines.map((line) => (
        <p key={line} className="px-3.5 pb-1.5 text-small text-muted wrap-anywhere">
          {line}
        </p>
      ))}
      {unconfirmed.length ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5">
          <span className="min-w-0 flex-1 basis-60 text-small text-appr-badge-fg">
            Switched on from another device. This app does not link it before you say so.
          </span>
          <Button
            aria-label={`Use it in this app: ${name}`}
            onClick={() => linked.confirm(computer, unconfirmed)}
          >
            Use it in this app
          </Button>
        </div>
      ) : null}
      {problems.map((problem) => (
        <Problem
          key={`${problem.message} ${problem.command}`}
          name={name}
          problem={problem}
          onRetry={() => linked.retry(problem.pairs)}
        />
      ))}
    </section>
  );
}

function Problem({
  name,
  problem: { message, command, pairs },
  onRetry,
}: {
  name: string;
  problem: LinkedProblem;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-2 px-3.5 pb-2 text-small">
      <p className="text-error wrap-anywhere">{message}</p>
      {command === undefined ? null : <Command text={command} />}
      {pairs.length ? (
        <Button aria-label={`Try again with ${name}`} onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}
