import type { Params } from "@whaleshark/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useMachines } from "../machines";
import { namesText } from "../other-computers";
import { PhonesProvider, useComputerPhones } from "../phones";
import { retryHub, useInStep, useSavedSetting } from "../saved-settings";
import { SettingsGroup, SettingsRow } from "../settings";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Switch } from "../ui/Switch";
import type { HubComputers } from "./computers";
import { useHubNow } from "./context";
import { namesOf } from "./words";

type Device = Omit<Params<"hub.approveDevice">, "by">;
type Picture = ReturnType<HubComputers["devices"]["picture"]>;
const approve = "Let in on all computers";
const remove = "Remove everywhere";
const switchName = "Let in the devices of the hub";

export function HubDevices({
  withPhones = false,
  previewOnly = false,
}: {
  withPhones?: boolean;
  previewOnly?: boolean;
}) {
  const now = useHubNow();
  const [shared] = useSavedSetting("sameEverywhere");
  if (!now || (!shared && !previewOnly)) return null;
  return (
    <Devices hub={now.hub} used={now.used} withPhones={withPhones} previewOnly={previewOnly} />
  );
}

function Devices({
  hub,
  used,
  withPhones,
  previewOnly,
}: {
  hub: HubComputers;
  used: string | null;
  withPhones: boolean;
  previewOnly: boolean;
}) {
  const { machines } = useMachines();
  const { devices } = hub;
  const picture = useSyncExternalStore(devices.subscribe, devices.picture);
  const { preview, key } = picture;
  useEffect(() => () => devices.picture().preview?.answer(), [devices]);
  return (
    <>
      {!previewOnly &&
        machines.map(({ id, serverId, name }) =>
          serverId ? (
            <Held
              key={id}
              hub={hub}
              computer={serverId}
              machine={id}
              name={name}
              picture={picture}
            />
          ) : null,
        )}
      {!previewOnly && used && picture.hub === used ? (
        <List key={used} hub={hub} used={used} withPhones={withPhones} picture={picture} />
      ) : null}
      {preview ? (
        <Keep
          key={preview.computer}
          preview={preview}
          name={hub.nameOf(preview.computer) ?? "this computer"}
          ownKey={key}
        />
      ) : null}
    </>
  );
}

function Held({
  hub,
  computer,
  machine,
  name,
  picture,
}: {
  hub: HubComputers;
  computer: string;
  machine: string;
  name: string;
  picture: Picture;
}) {
  const step = useInStep(machine);
  if (step.state !== "hub-change") return null;
  const review = async () => {
    if (await hub.devices.review(computer)) retryHub(machine);
  };
  return (
    <SettingsGroup title={name}>
      <SettingsRow
        name="Changing the hub"
        description={step.message}
        failure={picture.problem ?? null}
        control={() => (
          <Button disabled={picture.busy} onClick={() => void review()}>
            Choose devices to keep
          </Button>
        )}
      />
    </SettingsGroup>
  );
}

function List({
  hub,
  used,
  withPhones,
  picture,
}: {
  hub: HubComputers;
  used: string;
  withPhones: boolean;
  picture: Picture;
}) {
  const { machines } = useMachines();
  const { states, problem, busy } = picture;
  const { devices } = hub;
  const own = states.get(used);
  const machine = machines.find((row) => row.serverId === used);
  if (!own?.list || !machine) return null;
  const state = hub.picture().states.get(used);
  const names = namesOf(used, hub.known(), state);
  const name = (id: string) => names.get(id) ?? "Another computer";
  const rows = <DeviceRows hub={hub} used={used} machine={machine.id} picture={picture} />;
  return (
    <SettingsGroup title="Devices of the hub" caption={withPhones ? machine.name : undefined}>
      <div className="wrap-anywhere">
        {withPhones ? (
          rows
        ) : (
          <PhonesProvider computers={[{ id: machine.id, name: machine.name, connected: true }]}>
            {rows}
          </PhonesProvider>
        )}
        {own.computers.map(({ computer, on, applied, elsewhere, problem: issue }) => {
          const pending = on === true && own.list?.removed.some((r) => r.seq > applied);
          const offline =
            !hub.picture().states.has(computer) && !state?.reach?.computers.includes(computer);
          const manual = own.list?.removed.some((r) => elsewhere.includes(r.key));
          return (
            <div key={computer} className="px-3.5 text-small wrap-anywhere">
              {pending ? (
                <p role="status">
                  Still to do on {name(computer)}
                  {offline ? ", which is offline" : ""}
                </p>
              ) : null}
              {manual ? <p>Remove the handwritten key on {name(computer)} too.</p> : null}
              {issue ? (
                <p className="text-error">
                  {name(computer)}: {issue}
                </p>
              ) : null}
            </div>
          );
        })}
        {[...states].map(([id, snapshot]) =>
          id === used ? null : (
            <SettingsRow
              key={id}
              name={name(id)}
              description={switchName}
              failure={snapshot.problem ?? null}
              control={() => (
                <Switch
                  aria-label={switchName + " on " + name(id)}
                  checked={snapshot.enabledFor === used}
                  disabled={busy}
                  onCheckedChange={(on) => void devices.switchOn(id, on)}
                />
              )}
            />
          ),
        )}
        <div className="px-3.5 text-small text-muted wrap-anywhere">
          <p>Whoever controls the hub can let devices in on computers with this switch on.</p>
          <details>
            <summary>How this works</summary>
            <p>
              Pair a device with the hub first. Approve it from a device Whaleshark let in there. It
              can then do everything you can on those computers, including letting other devices in.
            </p>
            <p>
              Removal also ends access you gave separately. An offline computer may still let the
              device in until it checks in. Remove keys you added by hand yourself.
            </p>
          </details>
        </div>
        {problem || own.problem ? (
          <p role="alert" className="px-3.5 text-small text-error wrap-anywhere">
            {problem ?? own.problem}
          </p>
        ) : null}
      </div>
    </SettingsGroup>
  );
}

function DeviceRows({
  hub,
  used,
  machine,
  picture,
}: {
  hub: HubComputers;
  used: string;
  machine: string;
  picture: Picture;
}) {
  const phones = useComputerPhones().find((one) => one.id === machine)?.read?.status;
  const [asking, setAsking] = useState<{ device: Device; removing: boolean; reaches: string }>();
  const { key, busy, states } = picture;
  const own = states.get(used);
  if (!own?.list) return null;
  const { devices } = own.list;
  const all = new Map<string, Device>();
  for (const { key: publicKey, name, device } of phones?.status === "available"
    ? phones.phones
    : [])
    if (publicKey)
      all.set(publicKey, {
        key: publicKey,
        name,
        device: publicKey === key ? "computer" : (device ?? "phone"),
      });
  for (const device of devices)
    all.set(device.key, { key: device.key, name: device.name, device: device.device });
  const approved = (one: Device) => devices.some((d) => d.key === one.key);
  const names = namesOf(used, hub.known(), hub.picture().states.get(used));
  const reaches = namesText([
    hub.nameOf(used) ?? "the hub",
    ...own.computers.flatMap(({ computer, on }) =>
      on === true ? [names.get(computer) ?? "another computer"] : [],
    ),
  ]);
  const removing = asking?.removing;
  return (
    <>
      {[...all.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((one) => (
          <SettingsRow
            key={one.key}
            name={one.name}
            description={[one.key === key ? "This app" : "", approved(one) ? "Let in" : "Waiting"]
              .filter(Boolean)
              .join(" · ")}
            control={() => (
              <Button
                disabled={busy}
                onClick={() => setAsking({ device: one, removing: approved(one), reaches })}
              >
                {approved(one) ? remove : approve}
              </Button>
            )}
          />
        ))}
      {!all.size ? (
        <p className="px-3.5 text-small text-muted">
          Pair a device with the hub to let it in here.
        </p>
      ) : null}
      {asking &&
      all.get(asking.device.key)?.name === asking.device.name &&
      asking.reaches === reaches &&
      approved(asking.device) === removing ? (
        <Dialog
          open
          title={removing ? "Remove everywhere?" : "Let in on all computers?"}
          onOpenChange={() => setAsking(undefined)}
          footer={
            <>
              <DialogClose>
                <Button>Cancel</Button>
              </DialogClose>
              <Button
                variant={removing ? "danger" : "primary"}
                disabled={busy}
                onClick={() => {
                  setAsking(undefined);
                  void hub.devices.decide(used, asking.device, asking.removing);
                }}
              >
                {removing ? "Remove" : "Let in"}
              </Button>
            </>
          }
        >
          <p className="wrap-anywhere">
            {removing
              ? `Remove ${asking.device.name} from ${reaches}, even where you let it in separately?`
              : `Let ${asking.device.name} do everything you can on ${reaches}?`}
          </p>
          {removing && asking.device.key === key ? (
            <p>This app will lose its connections. Check progress on another device.</p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}

function Keep({
  preview,
  name,
  ownKey,
}: {
  preview: NonNullable<Picture["preview"]>;
  name: string;
  ownKey: string | undefined;
}) {
  const [keep, setKeep] = useState<string[]>([]);
  return (
    <Dialog
      open
      title="Which devices should stay?"
      onOpenChange={() => preview.answer()}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="danger" onClick={() => preview.answer(keep)}>
            Switch off
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">Only the devices you check will keep their access on {name}.</p>
      {preview.affected.map((one) => (
        <Checkbox
          key={one.key}
          label={one.key === ownKey ? one.name + " (this app)" : one.name}
          description={one.connected ? "Connected" : null}
          checked={keep.includes(one.key)}
          onCheckedChange={(on) =>
            setKeep(on ? [...keep, one.key] : keep.filter((k) => k !== one.key))
          }
        />
      ))}
      {preview.affected.some((one) => one.key === ownKey && !keep.includes(one.key)) ? (
        <p>This app will lose its connection.</p>
      ) : null}
    </Dialog>
  );
}
