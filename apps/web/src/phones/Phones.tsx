import type { PairedPhone } from "@whaleshark/protocol";
import { useState } from "react";
import { useDesktop } from "../connection";
import { localMachine, useBackground, usePhonesDoor } from "../desktop";
import { inSentence } from "../machines";
import { useMinuteClock } from "../sessions";
import { SettingsGroup } from "../settings";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { AllowNewVersion } from "./AllowNewVersion";
import { phonesAt, useComputerPhones, type ComputerPhones } from "./context";
import { phoneRows } from "./phone-rows";
import { PhoneDialog } from "./PhoneDialog";
import { listProblem, PhoneRowView } from "./PhoneRowView";
import { RemovePhone } from "./RemovePhone";
import { useSignOutOthers } from "./SignOutOthers";
import type { PhonesSource } from "./source";

/** The phones that the computers of `PhonesProvider` know, and the way to add one. */
export function Phones() {
  const computers = useComputerPhones();
  const [adding, setAdding] = useState<string>();
  const [removing, setRemoving] = useState<{
    phone: PairedPhone;
    name: string;
    alsoByHand: boolean;
    source: PhonesSource;
  }>();
  const ready = computers.filter(({ connected }) => connected);
  const only = ready.length === 1 ? ready[0] : undefined;
  const now = useMinuteClock();
  const signOut = useSignOutOthers(computers);
  if (!computers.length && !adding) return null;
  const rows = phoneRows(computers.flatMap(phonesAt));
  const othersToo = rows.some(({ device }) => device === "computer");
  const title = othersToo ? "Phones and other devices" : "Phones";
  const askToRemove = (phone: PairedPhone, computer: string) => {
    const at = computers.find(({ id }) => id === computer);
    if (at?.read?.status.status !== "available") return;
    const alsoByHand = !!phone.key && at.read.status.byHand.some((item) => item.key === phone.key);
    setRemoving({ phone, name: at.name, source: at.read.source, alsoByHand });
  };
  return (
    <SettingsGroup
      title={title}
      actions={
        <>
          {only ? (
            <Button onClick={() => setAdding(only.id)}>Add a phone</Button>
          ) : ready.length ? (
            <Menu align="end" trigger={<Button>Add a phone</Button>}>
              {ready.map(({ id, name }) => (
                <MenuItem key={id} onClick={() => setAdding(id)}>
                  {`To ${inSentence(name)}`}
                </MenuItem>
              ))}
            </Menu>
          ) : null}
          {signOut.button}
        </>
      }
    >
      <p className="px-3.5 pb-1 text-small text-muted">
        A {othersToo ? "device you let in" : "phone you add"} can do everything on that computer
        that this app can.
      </p>
      {signOut.report}
      <div className="mx-3.5 overflow-x-auto [container-type:inline-size]">
        <table aria-label={title} className="w-full text-left text-small">
          <thead className="text-muted">
            <tr>
              <th scope="col" className="sticky left-0 min-w-40 bg-sheet py-1 font-normal">
                Device
              </th>
              {computers.map(({ id, name }) => (
                <th key={id} scope="col" className="min-w-28 px-2 py-1 font-normal wrap-anywhere">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          {rows.map((row) => (
            <PhoneRowView
              key={row.id}
              computers={computers}
              row={row}
              now={now}
              onRemove={askToRemove}
            />
          ))}
          {!rows.length ? (
            <tbody>
              <tr className="border-t border-line text-muted">
                <th scope="row" className="py-2 font-normal">
                  Devices
                </th>
                {computers.map((computer) => (
                  <td key={computer.id} className="px-2 py-2">
                    {listProblem(computer) ?? "No pairings"}
                  </td>
                ))}
              </tr>
            </tbody>
          ) : null}
        </table>
      </div>
      {computers.map((computer) => (
        <PhonesNotes
          key={computer.id}
          computer={computer}
          adding={adding === computer.id}
          onAdded={() => setAdding(undefined)}
        />
      ))}
      {removing ? <RemovePhone {...removing} onClose={() => setRemoving(undefined)} /> : null}
    </SettingsGroup>
  );
}

function PhonesNotes({
  computer: { id, name, read },
  adding,
  onAdded,
}: {
  computer: ComputerPhones;
  adding: boolean;
  onAdded: () => void;
}) {
  const { linux } = useDesktop();
  const windows = linux && id === localMachine ? linux.phones : undefined;
  const door = usePhonesDoor(windows);
  const { on: running } = useBackground(windows && linux?.background);
  if (!read) return null;
  const { source, status } = read;
  const offline = status.status === "unavailable" && status.reason === "not-connected";
  if (offline && !adding) return null;
  const phones = status.status === "available" ? status.phones : [];
  return (
    <div className="flex flex-col items-start gap-1 px-3.5 empty:hidden">
      {status.status === "failed" ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          The devices on {inSentence(name)} could not be read. {status.message}
        </p>
      ) : null}
      {(status.status === "available" && !status.canSignOut) ||
      (status.status === "unavailable" && status.reason === "old-server") ? (
        <p className="text-small text-muted wrap-anywhere">
          Update the server on {inSentence(name)} to sign out other devices.
        </p>
      ) : null}
      {phones.length && door.problem && !door.renew && !adding ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {door.problem}
        </p>
      ) : null}
      {door.renew && windows && !adding ? (
        <AllowNewVersion phones={windows} problem={door.problem} networks={door.renew.networks} />
      ) : null}
      {phones.length && windows && !door.problem ? (
        <p className="text-small text-muted">
          {running
            ? "They can connect while Whaleshark runs on this computer, also when its window is closed."
            : "They can connect only while Whaleshark is open on this computer."}
        </p>
      ) : null}
      {adding ? (
        <PhoneDialog
          source={source}
          name={name}
          windows={windows && { phones: windows, step: door.step, first: !phones.length }}
          onClose={onAdded}
        />
      ) : null}
    </div>
  );
}
