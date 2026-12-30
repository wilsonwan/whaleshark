import type { PairedPhone } from "@whaleshark/protocol";
import { Monitor, Smartphone } from "lucide-react";
import { useId, useState } from "react";
import { toneDot } from "../connection";
import { inSentence } from "../machines";
import { agoText, dateTimeText } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { FoldButton } from "../ui/FoldedRow";
import type { ComputerPhones } from "./context";
import { connectedAt, type PhonePlace, type PhoneRow } from "./phone-rows";

function placeText(place: PhonePlace, listed: PairedPhone, now: number): string {
  const added = listed.addedAt === null ? [] : [`Added ${agoText(listed.addedAt, now)}`];
  const last = listed.lastConnectedAt;
  const connected = connectedAt(place)
    ? "Connected now"
    : last === null
      ? "Never connected"
      : `Last connected ${agoText(last, now)}`;
  return [...added, connected].join(" · ");
}

export function listProblem({ connected, read }: ComputerPhones) {
  if (!connected) return "Offline";
  const status = read?.status;
  if (status?.status === "available") return null;
  if (status?.status === "failed") return "List unavailable";
  if (status?.reason === "old-server") return "Update needed";
  if (status?.reason === "not-connected") return "Offline";
  return "Checking…";
}

function ConnectionCell({
  computer,
  row,
  now,
}: {
  computer: ComputerPhones;
  row: PhoneRow;
  now: number;
}) {
  const problem = listProblem(computer);
  if (problem) return <span className="text-muted">{problem}</span>;
  const here = row.places.filter((place) => place.computer.id === computer.id);
  if (!here.length) return <span className="text-muted">No pairing</span>;
  if (here.some(connectedAt))
    return (
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className={cx("size-2 shrink-0 rounded-full", toneDot.connected)} />
        Now
      </span>
    );
  const times = here.flatMap(({ listed }) => listed?.lastConnectedAt ?? []);
  if (!times.length) return <>Never connected</>;
  const last = Math.max(...times);
  return <span title={dateTimeText(last)}>{agoText(last, now)}</span>;
}

export function PhoneRowView({
  row,
  computers,
  now,
  onRemove,
}: {
  row: PhoneRow;
  computers: readonly ComputerPhones[];
  now: number;
  onRemove: (phone: PairedPhone, computer: string) => void;
}) {
  const [expanded, expand] = useState(false);
  const details = useId();
  const { name, places } = row;
  const current = places.some((place) => place.current);
  const byHand = places.every(({ listed }) => !listed);
  const Icon = row.device === "phone" ? Smartphone : Monitor;
  return (
    <tbody aria-label={name} className="border-t border-line">
      <tr>
        <th scope="row" className="sticky left-0 bg-sheet py-1 pr-3 font-normal">
          <FoldButton
            expanded={expanded}
            controls={details}
            icon={<Icon aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />}
            onToggle={() => expand(!expanded)}
          >
            <span className="text-ui">{name}</span>
            {current ? <span className="text-muted">This device</span> : null}
            {byHand ? <span className="text-muted">Added by hand</span> : null}
          </FoldButton>
        </th>
        {computers.map((computer) => (
          <td key={computer.id} className="px-2 py-1">
            <ConnectionCell computer={computer} row={row} now={now} />
          </td>
        ))}
      </tr>
      {expanded ? (
        <tr>
          <td colSpan={computers.length + 1}>
            <ul
              id={details}
              aria-label={`Computers of ${name}`}
              className="sticky left-0 flex w-[100cqw] flex-col gap-2 pb-3 pl-6"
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
          </td>
        </tr>
      ) : null}
    </tbody>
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
  const { computer, listed, byHand, current } = place;
  return (
    <li className="flex items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
        <span>
          {computer.name} · {listed?.name ?? byHand?.name}
          {current ? " · This device" : null}
        </span>
        {listed ? <span className="text-muted">{placeText(place, listed, now)}</span> : null}
        {listed?.byHub ? (
          <span className="text-muted">
            The hub grants access. Use Remove everywhere in Devices of the hub.
          </span>
        ) : null}
        {byHand ? (
          <span className="text-muted">
            {listed ? `${byHand.name} also connects with a key added by hand.` : "Added by hand."}{" "}
            Manage this access separately in{" "}
            <code className="font-code text-code">~/.ssh/authorized_keys</code> on{" "}
            {inSentence(computer.name)}.
          </span>
        ) : null}
      </div>
      {listed && place.removable ? (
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
