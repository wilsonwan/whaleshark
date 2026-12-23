import type { PairedPhone } from "@whaleshark/protocol";
import { MonitorSmartphone, Smartphone } from "lucide-react";
import { useId, useState } from "react";
import { toneDot } from "../connection";
import { inSentence } from "../machines";
import { namesText } from "../other-computers";
import { agoText } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { FoldButton } from "../ui/FoldedRow";
import { connectedAt, type PhonePlace, type PhoneRow } from "./phone-rows";

const lastConnected = (time: number | null, now: number) =>
  time === null ? "Never connected" : `Last connected ${agoText(time, now)}`;

function placeText(place: PhonePlace, listed: PairedPhone, now: number): string {
  const added = listed.addedAt === null ? [] : [`Added ${agoText(listed.addedAt, now)}`];
  const connected = connectedAt(place)
    ? "Connected now"
    : lastConnected(listed.lastConnectedAt, now);
  return [...added, connected].join(" · ");
}

export function PhoneRowView({
  row,
  now,
  onRemove,
}: {
  row: PhoneRow;
  now: number;
  onRemove: (phone: PairedPhone, computer: string) => void;
}) {
  const [expanded, expand] = useState(false);
  const details = useId();
  const { name, places, connectedTo } = row;
  const byHand = places.every(({ listed }) => !listed);
  const Icon = row.device === "phone" ? Smartphone : MonitorSmartphone;
  return (
    <div role="group" aria-label={name} className="flex flex-col">
      <div className="flex px-3.5 py-1.5">
        <FoldButton
          expanded={expanded}
          controls={details}
          icon={<Icon aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />}
          onToggle={() => expand(!expanded)}
        >
          <span className="text-ui">{name}</span>
          <span className="flex items-baseline gap-1.5 text-small text-muted">
            {connectedTo.length ? (
              <span aria-hidden className={cx("size-2 shrink-0 rounded-full", toneDot.connected)} />
            ) : null}
            <span className="min-w-0">
              {connectedTo.length
                ? `Connected to ${namesText(connectedTo.map(inSentence))}`
                : lastConnected(row.lastConnectedAt, now)}
              {byHand ? " · Added by hand" : null}
            </span>
          </span>
        </FoldButton>
      </div>
      {expanded ? (
        <ul
          id={details}
          aria-label={`Computers of ${name}`}
          className="flex flex-col gap-2 pr-3.5 pb-3 pl-9.5 text-small"
        >
          {places.map((place) => (
            <PlaceView
              key={`${place.computer.id} ${place.listed?.id}`}
              place={place}
              phone={name}
              now={now}
              onRemove={onRemove}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function PlaceView({
  place,
  phone,
  now,
  onRemove,
}: {
  place: PhonePlace;
  phone: string;
  now: number;
  onRemove: (phone: PairedPhone, computer: string) => void;
}) {
  const { computer, listed, byHand } = place;
  return (
    <li className="flex items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
        <span>{computer.name}</span>
        {listed ? <span className="text-muted">{placeText(place, listed, now)}</span> : null}
        {byHand ? (
          <span className="text-muted">
            Its key was {listed ? "also " : null}added by hand. To take it away, delete its line
            from <code className="font-code text-code">~/.ssh/authorized_keys</code> on{" "}
            {inSentence(computer.name)}.
          </span>
        ) : null}
      </div>
      {listed ? (
        <Button
          size="small"
          aria-label={`Remove ${phone} from ${inSentence(computer.name)}`}
          onClick={() => onRemove(listed, computer.id)}
        >
          Remove
        </Button>
      ) : null}
    </li>
  );
}
