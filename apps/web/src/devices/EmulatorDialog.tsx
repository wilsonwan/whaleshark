import { useId, useState, type ReactNode } from "react";
import {
  sameEmulatorSettings,
  type Device,
  type EmulatorSettings,
  type EmulatorSize,
} from "@whaleshark/protocol";
import type { Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl";
import { AndroidVersion } from "./AndroidVersion";
import { TestingOnIt } from "./EmulatorRow";
import type { DevicePort } from "./source";
import { ReadTerms, sizeWords, useInstallation } from "./ToolsSetup";
import type { DeviceUser } from "./use";

const sizes: SegmentedOption<EmulatorSize>[] = [
  { value: "small", label: "Small" },
  { value: "phone", label: "Phone" },
  { value: "foldable", label: "Foldable" },
  { value: "tablet", label: "Tablet" },
];
type Memory = "automatic" | "2" | "4" | "6";
const memories: SegmentedOption<Memory>[] = [
  { value: "automatic", label: "Automatic" },
  { value: "2", label: "2 GB" },
  { value: "4", label: "4 GB" },
  { value: "6", label: "6 GB" },
];
const gigabytes: Record<Memory, EmulatorSettings["memory"]> = {
  automatic: undefined,
  "2": 2,
  "4": 4,
  "6": 6,
};
/** As many as fit beside their label. */
const maxShownVersions = 5;

function Setting({ label, children }: { label: string; children: (labelId: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1">
      <span id={id}>{label}</span>
      {children(id)}
    </div>
  );
}

function Choice<Value extends string>({
  label,
  ...control
}: {
  label: string;
  options: SegmentedOption<Value>[];
  value: Value;
  onValueChange: (value: Value) => void;
}) {
  return (
    <Setting label={label}>
      {(id) => <SegmentedControl aria-labelledby={id} {...control} />}
    </Setting>
  );
}

export interface EmulatorDialogProps {
  port: DevicePort;
  versions: string[];
  /** Whether the server can install others. */
  hasMoreVersions: boolean;
  computer: string;
  /** The emulator to change. Without it, a new one. */
  device: Device | undefined;
  /** Whose agent uses it. */
  user: DeviceUser | undefined;
  choose: (device: string) => void;
  watchSave: (settings: EmulatorSettings) => () => void;
  saved: boolean;
  isOpen: boolean;
  close: () => void;
}

/** The settings of an emulator of the server's own. */
export function EmulatorDialog({
  port,
  versions,
  hasMoreVersions,
  computer,
  device,
  user,
  choose,
  watchSave,
  saved,
  isOpen,
  close,
}: EmulatorDialogProps) {
  const [settings, setSettings] = useState<EmulatorSettings>();
  const [created, setCreated] = useState<string>();
  const [isDeleting, setDeleting] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const old = device?.settings;
  const now = settings ?? old ?? { size: "phone", version: versions[0] ?? "" };
  const isRunning = device !== undefined && (device.state !== "off" || device.isStopping === true);
  const shown = versions.slice(0, maxShownVersions);
  if (old && !shown.includes(old.version)) shown.push(old.version);
  const hasToInstall = !created && !device && !versions.includes(now.version);
  const { offer, accept, ...installation } = useInstallation(port, now.version, hasToInstall);
  const install = async () => {
    if (await accept(now)) close();
  };

  const wait = async (work: () => Promise<Outcome<unknown>>) => {
    setBusy(true);
    setProblem(undefined);
    const outcome = await work();
    setBusy(false);
    if (outcome.ok) close();
    else setProblem(outcome.failure.message);
  };
  const startId = saved ? device?.id : created;
  const save = async () => {
    if (device && !saved) {
      const stopWatching = isRunning ? watchSave(now) : undefined;
      const changed = await port.change(device.id, now, old).finally(stopWatching);
      if (changed.ok && isRunning) choose(changed.value.device);
      return changed;
    }
    let id = startId;
    if (!id) {
      const made = await port.create(now);
      if (!made.ok) return made;
      id = made.value.device;
      setCreated(id);
    }
    const started = await port.start(id);
    if (started.ok) choose(started.value.device);
    return started;
  };
  const memory = String(now.memory ?? "automatic") as Memory;
  const isSame = sameEmulatorSettings(old, now);

  return (
    <Dialog
      title={device?.name ?? "New emulator"}
      showClose={false}
      open={isOpen}
      onOpenChange={(next) => {
        if (!next && !isBusy) close();
      }}
      footer={
        isDeleting && device ? (
          <>
            <Button variant="quiet" disabled={isBusy} onClick={() => setDeleting(false)}>
              Keep
            </Button>
            <Button
              variant="danger"
              disabled={isBusy}
              onClick={() => void wait(() => port.delete(device.id))}
            >
              Delete
            </Button>
          </>
        ) : (
          <>
            {device && !saved && (
              <Button
                variant="quiet"
                className="mr-auto text-error!"
                disabled={isBusy}
                onClick={() => setDeleting(true)}
              >
                Delete
              </Button>
            )}
            <DialogClose>
              <Button variant="quiet" disabled={isBusy}>
                Cancel
              </Button>
            </DialogClose>
            {!hasToInstall ? (
              <Button
                variant="primary"
                disabled={isBusy || (!saved && isSame)}
                onClick={() => void wait(save)}
              >
                {startId ? "Start again" : device ? "Save" : "Create and start"}
              </Button>
            ) : installation.hasFailed ? (
              <Button onClick={installation.readAgain}>Try again</Button>
            ) : (
              <Button
                variant="primary"
                disabled={!installation.canAccept}
                onClick={() => void install()}
              >
                Accept and install
              </Button>
            )}
          </>
        )
      }
    >
      {created && <p>Emulator created.</p>}
      {saved && <p>Settings saved.</p>}
      {!startId && !isDeleting && (
        <>
          <Choice
            label="Size"
            options={sizes}
            value={now.size}
            onValueChange={(size) => setSettings({ ...now, size })}
          />
          {hasMoreVersions && !device ? (
            <Setting label="Android">
              {(id) => (
                <AndroidVersion
                  aria-labelledby={id}
                  port={port}
                  versions={versions}
                  value={now.version}
                  onValueChange={(version) => setSettings({ ...now, version })}
                />
              )}
            </Setting>
          ) : (
            <Choice
              label="Android"
              options={shown.map((value) => ({ value, label: value }))}
              value={now.version}
              onValueChange={(version) => setSettings({ ...now, version })}
            />
          )}
          <Choice
            label="Memory"
            options={memories}
            value={memory}
            onValueChange={(next) => setSettings({ ...now, memory: gigabytes[next] })}
          />
        </>
      )}
      <div role="status" className="flex flex-col gap-1 text-small text-muted">
        {user && (
          <p>
            <TestingOnIt user={user} />
          </p>
        )}
        {isDeleting && <p>Delete {device?.name} with the apps and data on it?</p>}
        {!startId && !isDeleting && old && old.version !== now.version && (
          <p className="text-appr-badge-fg">
            With another Android it starts empty. The apps and data on it are deleted.
          </p>
        )}
        {!isDeleting && isRunning && !isSame && (
          <p>{device.name} starts again with the new settings.</p>
        )}
        {hasToInstall && (
          <p>
            Android {now.version} is not on {computer} yet. {offer && sizeWords(offer)}
          </p>
        )}
      </div>
      {hasToInstall && offer && (
        <div className="-ml-2.5">
          <ReadTerms
            terms={offer.terms}
            canAccept={installation.canAccept}
            accept={() => void install()}
          />
        </div>
      )}
      {(problem ?? installation.problem) && (
        <p role="alert" className="text-small text-error">
          {problem ?? installation.problem}
        </p>
      )}
    </Dialog>
  );
}
