import { useState } from "react";
import { useDesktop } from "../connection";
import {
  permissionName,
  pressYes,
  usePhonesDoor,
  type DesktopPhones,
  type OpenNetwork,
} from "../desktop";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

function useRenew(phones: DesktopPhones) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const allow = async () => {
    setBusy(true);
    setFailure(undefined);
    const reply = await phones.renew();
    setBusy(false);
    if (!reply.ok) setFailure(reply.message);
  };
  return { busy, failure, allow };
}

const asking = `${pressYes}…`;

function carriedOver(networks: readonly OpenNetwork[]): string | undefined {
  const names = networks.map((kind) =>
    kind === "public" ? "public networks" : "networks of organisations",
  );
  return names.length ? `This includes ${names.join(" and ")}, as you chose before.` : undefined;
}

function Failure({ text }: { text?: string }) {
  return text ? (
    <p role="alert" className="text-error wrap-anywhere">
      {text}
    </p>
  ) : null;
}

/** Stands under the phones in Connections, next to why they cannot connect. */
export function AllowNewVersion({
  phones,
  networks,
}: {
  phones: DesktopPhones;
  networks: readonly OpenNetwork[];
}) {
  const { busy, failure, allow } = useRenew(phones);
  const more = carriedOver(networks);
  return (
    <div className="flex flex-col items-start gap-1 text-small">
      {more ? <p className="text-muted">{more}</p> : null}
      <Failure text={failure} />
      <Button size="small" disabled={busy} onClick={() => void allow()}>
        Allow
      </Button>
      {busy ? <p role="status">{asking}</p> : null}
    </div>
  );
}

function Notice({ phones, networks }: { phones: DesktopPhones; networks: readonly OpenNetwork[] }) {
  const { busy, failure, allow } = useRenew(phones);
  return (
    <Dialog
      open
      title="Allow the new version"
      onOpenChange={() => {
        if (!busy) phones.later();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={() => phones.later()}>
            Later
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void allow()}>
            Allow
          </Button>
        </>
      }
    >
      <p>
        Phones cannot connect until Windows allows the new version of Whaleshark.{" "}
        {carriedOver(networks)}
      </p>
      {busy ? (
        <p role="status">{asking}</p>
      ) : (
        <p>Windows asks for permission next. {permissionName} Press Yes there.</p>
      )}
      <Failure text={failure} />
    </Dialog>
  );
}

/** Asks once after an update, wherever the person is in the app. */
export function PhonesAfterUpdate() {
  const phones = useDesktop().linux?.phones;
  const { renew } = usePhonesDoor(phones);
  return phones && renew && !renew.later ? (
    <Notice phones={phones} networks={renew.networks} />
  ) : null;
}
