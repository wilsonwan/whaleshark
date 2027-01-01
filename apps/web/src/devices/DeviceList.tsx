import { useState } from "react";
import {
  sameEmulatorSettings,
  type Device,
  type DeviceList,
  type DeviceSetup,
  type DeviceUse,
  type EmulatorSettings,
} from "@whaleshark/protocol";
import { Plus, SlidersHorizontal, Smartphone, Tablet } from "lucide-react";
import { TitleText, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Row } from "../ui/Row";
import { chooseDevice, wholeList } from "./chosen";
import { EmulatorDialog } from "./EmulatorDialog";
import { EmulatorButtons, TestingOnIt, useEmulator } from "./EmulatorRow";
import { EmulatorLimit, EmulatorsProblem } from "./Emulators";
import type { DevicePort } from "./source";
import { useDeviceUser, type DeviceUser } from "./use";
import { ConnectPhone } from "./ConnectPhone";
import { ToolsOffer, ToolsProgress } from "./ToolsSetup";
import { placeOf } from "./words";

const stateWords: Record<Exclude<Device["state"], "ready" | "unauthorized">, string> = {
  off: "Off",
  starting: "Starting",
  offline: "Not reachable",
};

function DeviceIcon({ device, running }: { device: Device; running: boolean }) {
  const Icon = device.isTablet ? Tablet : Smartphone;
  return (
    <span className="relative flex">
      <Icon aria-hidden />
      {running && (
        <span className="absolute -right-1 -bottom-0.5 size-2 rounded-full bg-working ring-2 ring-sheet" />
      )}
    </span>
  );
}

function Nothing({ title, hint }: { title: string; hint?: string }) {
  return (
    <div role="status" className="m-auto flex max-w-80 flex-col gap-1 p-4 text-center">
      <p>{title}</p>
      {hint && <p className="text-small text-muted">{hint}</p>}
    </div>
  );
}

/** What stands in place of a list, as long as the computer has no tools for devices. */
function NoTools({
  port,
  list: { emulators, setup },
  computer,
  canSetUp,
}: {
  port: DevicePort;
  list: DeviceList;
  computer: string;
  canSetUp: boolean;
}) {
  if (setup?.progress)
    return (
      <div className="m-auto w-full max-w-120 p-4">
        <ToolsProgress port={port} version={setup.version} progress={setup.progress} />
      </div>
    );
  const problem = emulators?.problem;
  const title = `There are no Android tools on ${computer} yet`;
  if (!setup)
    return (
      <Nothing
        title={title}
        {...(canSetUp && { hint: "Google has none for this kind of computer." })}
      />
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-2">
      {problem && <EmulatorsProblem problem={problem} computer={computer} />}
      <div className="m-auto flex max-w-90 flex-col items-center gap-2 p-4">
        <Smartphone aria-hidden className="size-8 stroke-[1.5] text-muted" />
        <p className="text-center">{title}</p>
        <ToolsOffer port={port} setup={setup} computer={computer} />
      </div>
    </div>
  );
}

/** Stands for the first emulator where only what runs it is missing. */
function EmulatorTools({
  port,
  setup,
  computer,
}: {
  port: DevicePort;
  setup: DeviceSetup;
  computer: string;
}) {
  const [isOpen, setOpen] = useState(false);
  if (setup.progress)
    return <ToolsProgress port={port} version={setup.version} progress={setup.progress} />;
  return (
    <>
      <Row
        className="min-h-13"
        icon={<Plus aria-hidden />}
        title="New emulator"
        detail={
          setup.problem ? (
            <span className="text-error">{setup.problem}</span>
          ) : (
            "Needs Google’s tools first"
          )
        }
        onClick={() => setOpen(true)}
      />
      <Dialog title="Install the Android tools" open={isOpen} onOpenChange={setOpen}>
        <div className="pb-3">
          <ToolsOffer port={port} setup={setup} computer={computer} />
        </div>
      </Dialog>
    </>
  );
}

function Waits({ blocker, userOf }: { blocker: Device | undefined; userOf: UserOf }) {
  if (!blocker) return "Waits until another one stops";
  const title = blocker.use && userOf(blocker.use).title;
  return title === undefined ? (
    <>Waits until {blocker.name} stops</>
  ) : (
    <>
      Waits until “<TitleText title={title} />” is done with {blocker.name}
    </>
  );
}

type UserOf = (use: DeviceUse) => DeviceUser;

function Details({ device, userOf }: { device: Device; userOf: UserOf }) {
  const { state, use, isStopping, failure } = device;
  const user = use && userOf(use);
  if (state === "unauthorized")
    return (
      <span className="text-appr-badge-fg">Say yes on the phone to “Allow USB debugging?”</span>
    );
  if (device.problem === "usb-rules")
    return <span className="text-appr-badge-fg">Linux needs the USB rules for Android</span>;
  const word = isStopping ? "Stopping" : state === "ready" ? "" : stateWords[state];
  return (
    <>
      {[placeOf(device), failure ? "" : word].filter(Boolean).join(" · ")}
      {failure && (
        <>
          {" · "}
          <span className="text-error">
            {failure === "start" ? "Did not start" : "Stopped by itself"}
          </span>
        </>
      )}
      {user && (
        <>
          {" · "}
          {user.isOwn ? (
            "the agent uses it"
          ) : user.title === undefined ? (
            "another agent uses it"
          ) : (
            <>
              “<TitleText title={user.title} />” uses it
            </>
          )}
        </>
      )}
    </>
  );
}

function DeviceRow({
  port,
  device,
  list,
  userOf,
  choose,
  away,
  edit,
}: {
  port: DevicePort;
  device: Device;
  list: DeviceList;
  userOf: UserOf;
  away: boolean;
  choose: (device: string) => void;
  /** Opens its settings. */
  edit: () => void;
}) {
  const { id, name, state, kind, use, waitsFor } = device;
  const doing = useEmulator(port, device, choose);
  const isReady = state === "ready";
  return (
    <li>
      <Row
        className="min-h-13"
        icon={<DeviceIcon device={device} running={isReady} />}
        title={<Revealed text={name} />}
        detail={
          doing.isAsking && use ? (
            <span className="text-appr-badge-fg">
              <TestingOnIt user={userOf(use)} /> Stop it?
            </span>
          ) : away ? (
            "The device has a window of its own"
          ) : waitsFor ? (
            <Waits blocker={list.devices.find((each) => each.id === waitsFor)} userOf={userOf} />
          ) : (
            <Details device={device} userOf={userOf} />
          )
        }
        onClick={isReady && !away ? () => choose(id) : undefined}
        end={
          <>
            {away && (
              <Button size="small" onClick={() => choose(id)}>
                Show it here
              </Button>
            )}
            {list.emulators && kind === "emulator" && (
              <>
                {device.settings && !device.isStopping && (
                  <IconButton
                    label={`Settings of ${name}`}
                    icon={<SlidersHorizontal />}
                    onClick={edit}
                  />
                )}
                <EmulatorButtons device={device} doing={doing} canStart={!list.emulators.problem} />
              </>
            )}
          </>
        }
      />
      {doing.problem && (
        <p role="alert" className="px-2.5 pb-2 text-small text-error">
          {doing.problem}
        </p>
      )}
    </li>
  );
}

function emulatorId({ id, offId }: Device) {
  return offId ?? id.replace(/^emulator-\d+:(Whaleshark_[a-f0-9]{8})$/, "avd:$1");
}

export function DeviceRows({
  port,
  list,
  session,
  computer,
  hasPhones,
  canPair,
  canSetUp,
  away,
  choose,
}: {
  port: DevicePort;
  list: DeviceList;
  session: Session;
  computer: string;
  /** Whether the server lists real phones. */
  hasPhones: boolean;
  canPair: boolean;
  /** Whether the server installs what is missing. */
  canSetUp: boolean;
  away: string | undefined;
  choose: (device: string) => void;
}) {
  const userOf = useDeviceUser(session);
  const [form, setForm] = useState<{
    number: number;
    saved?: boolean;
    isOpen: boolean;
    device: Device | undefined;
  }>();
  const edit = (device?: Device) => {
    if (device) chooseDevice(session, wholeList);
    setForm((last) => ({ number: (last?.number ?? 0) + 1, isOpen: true, device }));
  };
  const identity = form?.device && emulatorId(form.device);
  const findEdited = (rows: DeviceList) =>
    rows.devices.find((device) => emulatorId(device) === identity);
  const edited = findEdited(list);
  const watchSave = (settings: EmulatorSettings) =>
    port.watch((next) => {
      if (!form || !next.ok) return;
      const device = findEdited(next.value);
      if (
        device?.state === "off" &&
        !device.isStopping &&
        sameEmulatorSettings(device.settings, settings)
      )
        setForm((current) => (current === form ? { ...form, device, saved: true } : current));
    });
  if (
    form?.isOpen &&
    form.device?.settings &&
    (!sameEmulatorSettings(edited?.settings, form.device.settings) ||
      (form.saved && (edited?.state !== "off" || edited.isStopping)))
  )
    setForm(undefined);
  const { tools, devices, emulators, setup } = list;
  if (tools === "missing") return <NoTools {...{ port, list, computer, canSetUp }} />;
  if (tools === "failed")
    return <Nothing title={`The Android tools on ${computer} do not answer`} />;
  const canMake = !emulators?.problem && (emulators?.versions?.length ?? 0) > 0;
  const isEmpty = !devices.length && !emulators?.problem && !canMake && !setup;
  const nothing =
    isEmpty &&
    (emulators ? (
      <Nothing
        title={`There is no emulator on ${computer} yet`}
        hint="Make one in Android Studio, and it appears here."
      />
    ) : (
      <Nothing
        title={`No emulator runs on ${computer}`}
        hint="Start one there, and it appears here."
      />
    ));
  if (nothing && !hasPhones) return nothing;
  return (
    <div className="min-h-0 flex-1 overflow-auto p-2">
      {nothing}
      {emulators?.problem && <EmulatorsProblem problem={emulators.problem} computer={computer} />}
      {devices.length > 0 && (
        <ul aria-label="Devices">
          {devices.map((device) => (
            <DeviceRow
              key={device.id}
              away={away === device.id}
              {...{ port, device, list, userOf, choose }}
              edit={() => edit(device)}
            />
          ))}
        </ul>
      )}
      {canMake && setup?.progress && (
        <ToolsProgress port={port} version={setup.version} progress={setup.progress} />
      )}
      {canMake && (
        <Row
          className="min-h-13"
          icon={<Plus aria-hidden />}
          title="New emulator"
          detail={
            setup?.version &&
            setup.problem && (
              <span className="text-error">
                Android {setup.version}: {setup.problem}
              </span>
            )
          }
          onClick={() => edit()}
        />
      )}
      {!canMake && setup && <EmulatorTools port={port} setup={setup} computer={computer} />}
      {hasPhones && <ConnectPhone port={port} computer={computer} canPair={canPair} />}
      {form && (
        <EmulatorDialog
          key={form.number}
          port={port}
          versions={emulators?.versions ?? []}
          hasMoreVersions={canSetUp && emulators?.hasMoreVersions === true}
          computer={computer}
          device={edited ?? form.device}
          watchSave={watchSave}
          saved={!!form.saved}
          user={edited?.use && userOf(edited.use)}
          choose={choose}
          isOpen={form.isOpen}
          close={() => setForm({ ...form, isOpen: false })}
        />
      )}
      {emulators && !emulators.problem && (
        <EmulatorLimit port={port} emulators={emulators} computer={computer} />
      )}
    </div>
  );
}
