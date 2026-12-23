import type { PairedPhone } from "@whaleshark/protocol";
import { MonitorSmartphone, Smartphone } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useDesktop } from "../connection";
import { localMachine, useBackground, usePhonesDoor } from "../desktop";
import { inSentence, useMachinesStore } from "../machines";
import { agoText } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Menu, MenuItem } from "../ui/Menu";
import { Row } from "../ui/Row";
import { SettingsGroup } from "../settings";
import { AllowNewVersion } from "./AllowNewVersion";
import { mockPhones } from "./mock-source";
import { PhoneDialog } from "./PhoneDialog";
import { createPhonesSource, type PhonesSource } from "./source";

function lines(phone: PairedPhone, now: number): string {
  const added = phone.addedAt === null ? "" : `Added ${agoText(phone.addedAt, now)}`;
  const connected = phone.connected
    ? "Connected now"
    : phone.lastConnectedAt === null
      ? "Never connected"
      : `Last connected ${agoText(phone.lastConnectedAt, now)}`;
  return [added, connected].filter(Boolean).join(" · ");
}

function RemovePhone({
  phone,
  name,
  source,
  onClose,
}: {
  phone: PairedPhone;
  name: string;
  source: PhonesSource;
  onClose: () => void;
}) {
  const [state, setState] = useState<"asking" | "removing" | "elsewhere">("asking");
  const [failure, setFailure] = useState<string>();
  const remove = async () => {
    setState("removing");
    const reply = await source.remove(phone.id);
    if (!reply.ok) {
      setFailure(reply.failure.message);
      setState("asking");
    } else if (reply.value.keyElsewhere) setState("elsewhere");
    else onClose();
  };
  if (state === "elsewhere")
    return (
      <Dialog
        open
        title={`${phone.name} was removed`}
        onOpenChange={onClose}
        footer={
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        }
      >
        <p>
          The same key is also on a line that you added to{" "}
          <code className="font-code text-code">~/.ssh/authorized_keys</code> on {name}. Remove that
          line too, or it can still connect.
        </p>
      </Dialog>
    );
  return (
    <Dialog
      open
      title={`Remove ${phone.name}?`}
      onOpenChange={onClose}
      description={`This takes its key away from ${name} and ends its open connections.`}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="danger" disabled={state === "removing"} onClick={() => void remove()}>
            Remove
          </Button>
        </>
      }
    >
      {failure ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      ) : null}
    </Dialog>
  );
}

function usePhonesSource(machine: string, sample: boolean): PhonesSource | undefined {
  const { server } = useDesktop();
  const store = useMachinesStore();
  const desktop = store?.desktop;
  const [source, setSource] = useState<PhonesSource>();
  useEffect(() => {
    const own = desktop?.server(machine) ?? server;
    const made = sample
      ? mockPhones()
      : own && createPhonesSource(own, async () => desktop?.reached(machine));
    setSource(made);
    return () => made?.close();
  }, [desktop, server, machine, sample]);
  return source;
}

const nothing = { status: "unavailable", reason: "not-connected" } as const;
const never = () => () => {};

interface Computer {
  /** Its connection. */
  id: string;
  name: string;
  connected: boolean;
}

/** The phones that the computers let in, and the way to add one. */
export function Phones({
  computers,
  sample = false,
}: {
  computers: readonly Computer[];
  sample?: boolean;
}) {
  const { server } = useDesktop();
  const desktop = useMachinesStore()?.desktop;
  const [adding, setAdding] = useState<string>();
  const reachable = computers.filter(({ id }) => sample || desktop?.server(id) || server);
  const ready = reachable.filter(({ connected }) => connected);
  const only = ready.length === 1 ? ready[0] : undefined;
  if (!ready.length && !adding) return null;
  return (
    <SettingsGroup
      title="Phones"
      actions={
        only ? (
          <Button onClick={() => setAdding(only.id)}>Add a phone</Button>
        ) : ready.length ? (
          <Menu align="end" trigger={<Button>Add a phone</Button>}>
            {ready.map(({ id, name }) => (
              <MenuItem key={id} onClick={() => setAdding(id)}>
                {`To ${inSentence(name)}`}
              </MenuItem>
            ))}
          </Menu>
        ) : null
      }
    >
      <p className="px-3.5 pb-1 text-small text-muted">
        A phone you add can do everything on that computer that this app can.
      </p>
      {reachable.map(({ id, name }) => (
        <PhonesOf
          key={id}
          machine={id}
          name={name}
          named={reachable.length > 1}
          sample={sample}
          adding={adding === id}
          onAdded={() => setAdding(undefined)}
        />
      ))}
    </SettingsGroup>
  );
}

function PhonesOf({
  machine,
  name,
  named,
  sample,
  adding,
  onAdded,
}: {
  machine: string;
  name: string;
  /** Whether each phone says which computer it connects to. */
  named: boolean;
  sample: boolean;
  adding: boolean;
  onAdded: () => void;
}) {
  const source = usePhonesSource(machine, sample);
  const status = useSyncExternalStore(
    source?.subscribe ?? never,
    source?.status ?? (() => nothing),
  );
  const { linux } = useDesktop();
  const windows = linux && machine === localMachine ? linux.phones : undefined;
  const door = usePhonesDoor(windows);
  const { on: running } = useBackground(windows && linux?.background);
  const [removing, setRemoving] = useState<PairedPhone>();
  const offline = status.status === "unavailable" && status.reason === "not-connected";
  if (!source || (offline && !adding && !removing)) return null;
  const phones = status.status === "available" ? status.phones : [];
  const now = Date.now();
  return (
    <div className="flex flex-col items-start gap-1 px-3.5 empty:hidden">
      {phones.length ? (
        <ul
          aria-label={`Devices that ${name} lets in`}
          className="-mx-2.5 flex w-[calc(100%+20px)] flex-col"
        >
          {phones.map((phone) => (
            <li key={phone.id}>
              <Row
                icon={<MonitorSmartphone />}
                title={phone.name}
                detail={
                  <span className="whitespace-normal">
                    {named ? `On ${inSentence(name)} · ` : ""}
                    {lines(phone, now)}
                  </span>
                }
                end={
                  <Button
                    size="small"
                    aria-label={`Remove ${phone.name}`}
                    onClick={() => setRemoving(phone)}
                  >
                    Remove
                  </Button>
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
      {status.status === "failed" ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          The phones could not be read. {status.message}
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
      {removing ? (
        <RemovePhone
          phone={removing}
          name={name}
          source={source}
          onClose={() => setRemoving(undefined)}
        />
      ) : null}
    </div>
  );
}
