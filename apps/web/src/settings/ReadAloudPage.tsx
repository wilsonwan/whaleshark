import type { ReadAloudCloud, ReadAloudState } from "@whaleshark/protocol";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { downloadPercent, formatSize, useSpeechComputer } from "../dictation";
import {
  chosenConnection,
  computerOf,
  inSentence,
  isConnected,
  oncePerComputer,
  sessionComputer,
  useMachines,
  useSessionMachine,
} from "../machines";
import {
  chooseVoice,
  serviceReady,
  serviceNames,
  missingForService,
  shownService,
  speedLabel,
  speeds,
  unavailableLines,
  useDeviceVoices,
  usePlayerState,
  useReadAloud,
  useVoice,
  useVoiceChoice,
  voiceFor,
  type ReadAloudSource,
  type ReadAloudStatus,
  type VoiceChoice,
} from "../read-aloud";
import { useSavedSetting } from "../saved-settings";
import type { Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Select, type SelectItem } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { MissingLine } from "./CloudRows";
import { CloudVoice } from "./CloudVoice";
import { ComputerRow, SpeechWarning } from "./ComputerRow";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { UpdateHere } from "../connection";

type MachineRow = ReturnType<typeof useMachines>["machines"][number];
type ServiceState = ReadAloudCloud["services"][number];

export const sampleText =
  "Here is how replies will sound. The build passed, and two tests were slow.";
const sampleTarget = { session: "", item: "sample" };
const speedItems = speeds.map((speed) => ({ value: String(speed), label: speedLabel(speed) }));
const never = () => () => {};
const unknown = () => undefined;

function useStatus(source: ReadAloudSource | undefined): ReadAloudStatus | undefined {
  return useSyncExternalStore(
    source?.subscribe ?? never,
    source?.status ?? unknown,
    source?.status ?? unknown,
  );
}

const kinds = [
  { value: "model", label: "A model on a computer" },
  { value: "cloud", label: "A cloud service" },
  { value: "device", label: "This device's voice" },
] as const;

interface Places {
  machines: readonly MachineRow[];
  /** The connection chosen, `sessionComputer`, or null when this device has none to the one chosen. */
  value: string | null;
  machine: MachineRow | undefined;
  sentence: string;
}

export function useReadingPlaces({ kind, cloudComputer, modelComputer }: VoiceChoice): Places {
  const { machines } = useMachines();
  const lookup = useSpeechComputer();
  const active = machines.filter((machine) => machine.active);
  const rows = oncePerComputer(active, isConnected).toSorted(
    (a, b) => Number(b.kind === "local") - Number(a.kind === "local"),
  );
  const session = useSessionMachine();
  const computer = kind === "cloud" ? cloudComputer : modelComputer;
  const chosen = chosenConnection(computer, active, isConnected);
  const machine = active.find((row) => row.id === (chosen ?? session));
  if (chosen === null)
    return {
      machines: rows,
      value: sessionComputer,
      machine: machine ?? rows[0],
      sentence:
        rows.length > 1
          ? "the computer of the session"
          : inSentence(machine?.name ?? "this connection"),
    };
  return {
    machines: rows,
    value: machine?.id ?? null,
    machine,
    sentence: inSentence(
      machine?.name ??
        (computer && lookup(computer).name) ??
        "a computer that is not connected here",
    ),
  };
}

function whereTextGoes(
  kind: VoiceChoice["kind"],
  computer: string,
  service: ServiceState | undefined,
): ReactNode {
  if (kind === "device") return "Text goes to the voice you choose on this device.";
  if (kind === "model") return `Text goes to ${computer} and no further.`;
  if (!service) return `Text goes to ${computer}, and from there to the service.`;
  const name = serviceNames[service.id];
  const missing = missingForService(service);
  if (!missing) return `Text goes to ${computer}, and from there to ${name}, which may cost money.`;
  return (
    <MissingLine
      missing={missing}
      name={name}
      machine={computer}
      sends="answers"
      until="nothing is read aloud"
    />
  );
}

function ReadingWarning({
  places,
  choice,
  computer,
}: {
  places: Places;
  choice: VoiceChoice;
  computer: string;
}) {
  const tools = useReadAloud();
  const cloud = choice.kind === "cloud";
  const sources = places.machines.map((row) => tools?.sourceFor(row.id));
  const only = useSyncExternalStore(
    (listener) => {
      const stops = sources.map((source) => source?.subscribe(listener));
      return () => stops.forEach((stop) => stop?.());
    },
    () => {
      const ready = places.machines.filter((row, index) => {
        const status = sources[index]?.status();
        if (!isConnected(row) || status?.status !== "available") return false;
        const state = status.state;
        const service = state.cloud && shownService(choice.service, state.cloud);
        return cloud
          ? service && (!choice.service || choice.service === service.id) && serviceReady(service)
          : state.model.download.state === "ready" && state.engine.state !== "failed";
      });
      return ready.length === 1 ? ready[0]?.id : undefined;
    },
  );
  const ready = places.machines.filter((row) => row.id === only);
  return (
    <SpeechWarning
      computer={computer}
      cloud={cloud}
      ready={ready}
      choose={(id) => {
        const row = ready.find((row) => row.id === id);
        if (row)
          chooseVoice(
            cloud ? { cloudComputer: computerOf(row) } : { modelComputer: computerOf(row) },
          );
      }}
    />
  );
}

export function ReadAloudPage() {
  const tools = useReadAloud();
  const session = useSessionMachine();
  const choice = useVoiceChoice();
  const places = useReadingPlaces(choice);
  const { kind } = choice;
  const wanted = kind === "cloud" ? choice.cloudComputer : choice.modelComputer;
  const source =
    kind === "device" || !places.machine ? undefined : tools?.sourceFor(places.machine.id);
  const status = useStatus(source);
  const state = status?.status === "available" ? status.state : undefined;
  const service = state?.cloud && shownService(choice.service, state.cloud);
  const missing =
    kind !== "device" &&
    wanted &&
    wanted !== sessionComputer &&
    (!places.machine ||
      !isConnected(places.machine) ||
      (status?.status === "unavailable" && status.reason === "not-connected"));
  const [speed, setSpeed] = useSavedSetting("readAloud.speed");
  const [skipCode, setSkipCode] = useSavedSetting("readAloud.skipCode");

  return (
    <SettingsPageBody>
      <SettingsGroup label="Read with">
        <SettingsRow
          name="Read with"
          control={(id) => (
            <SegmentedControl
              aria-labelledby={id}
              options={kinds}
              value={kind}
              onValueChange={(next) => chooseVoice({ kind: next })}
            />
          )}
        />
        {kind !== "device" && (
          <ComputerRow
            computers={places.machines.map((machine) => ({
              id: machine.id,
              name: machine.name,
              local: machine.kind === "local",
              detail: isConnected(machine) ? undefined : "Not connected",
            }))}
            cloud={kind === "cloud"}
            wanted={wanted}
            value={places.value}
            onChange={(value) => {
              const machine = places.machines.find((row) => row.id === value);
              const computer = machine ? computerOf(machine) : sessionComputer;
              chooseVoice(
                kind === "cloud" ? { cloudComputer: computer } : { modelComputer: computer },
              );
            }}
          />
        )}
        <div className="px-3.5 py-1.5 text-small text-muted wrap-anywhere">
          {missing && wanted ? (
            <ReadingWarning places={places} choice={choice} computer={wanted} />
          ) : (
            whereTextGoes(kind, places.sentence, service)
          )}
        </div>
      </SettingsGroup>
      {!missing && (
        <SettingsGroup title="Voice">
          {kind === "device" ? (
            <DeviceVoiceRow />
          ) : !source || !state ? (
            <UnavailableRow status={status} machine={places.machine?.id ?? ""} />
          ) : kind === "model" ? (
            <>
              <ModelRow source={source} state={state} />
              <ModelVoiceRow state={state} />
            </>
          ) : state.cloud && service ? (
            <CloudVoice
              key={places.machine?.id}
              source={source}
              cloud={state.cloud}
              service={service}
              machine={inSentence(places.machine?.name ?? "this connection")}
            />
          ) : (
            <SettingsRow
              name="Service"
              description="The server is too old to read with a cloud service."
              note={<UpdateHere machine={places.machine?.id ?? ""} />}
              control={() => null}
            />
          )}
        </SettingsGroup>
      )}
      <SettingsGroup title="Reading">
        <SettingsRow
          name="Speed"
          control={(id) => (
            <Select
              aria-labelledby={id}
              items={speedItems}
              value={String(speed)}
              onValueChange={(value) => setSpeed(Number(value))}
              className="w-24"
            />
          )}
        />
        <SettingsRow
          name="Skip code blocks"
          description="Code inside a sentence is still read"
          control={(id) => (
            <Switch aria-labelledby={id} checked={skipCode} onCheckedChange={setSkipCode} />
          )}
        />
        {!missing && <SampleRow session={session} />}
      </SettingsGroup>
    </SettingsPageBody>
  );
}

function SampleRow({ session }: { session: string }) {
  const tools = useReadAloud();
  const player = usePlayerState();
  const voice = useVoice(session);
  const sampling = player?.target?.item === sampleTarget.item;
  const playing = sampling && player?.status !== "idle";
  return (
    <SettingsRow
      name="Sample"
      failure={sampling && player?.status === "idle" ? player.failure : null}
      control={() => (
        <Button
          disabled={!tools || (!voice.ready && !playing)}
          onClick={() => {
            if (playing) return tools?.player.stop();
            const chosen = voice.read();
            if (!chosen) return;
            tools?.player.play({
              target: sampleTarget,
              units: [{ text: sampleText, leaf: 0 }],
              ...chosen,
            });
          }}
        >
          {playing ? "Stop" : "Play a sample"}
        </Button>
      )}
    />
  );
}

function VoiceRow({
  items,
  value,
  description,
  onChange,
}: {
  items: SelectItem<string>[];
  value: string | null;
  description?: string | null;
  onChange: (voice: string) => void;
}) {
  return (
    <SettingsRow
      name="Voice"
      description={description}
      control={(id) => (
        <Select
          aria-labelledby={id}
          items={items}
          value={value}
          disabled={!items.length}
          onValueChange={onChange}
          className="w-64"
        />
      )}
    />
  );
}

function DeviceVoiceRow() {
  const [chosen, choose] = useSavedSetting("readAloud.deviceVoice");
  const voices = useDeviceVoices();
  const voice = voiceFor(voices, chosen)?.voiceURI ?? null;
  return (
    <VoiceRow
      items={voices.map((each) => ({
        value: each.voiceURI,
        label: each.name,
        note: each.localService ? each.lang : `${each.lang}, online`,
      }))}
      value={voice}
      description={
        !voices.length
          ? "This device has no voice."
          : voice === null
            ? "Every voice here needs the internet. Choose one to use it."
            : null
      }
      onChange={choose}
    />
  );
}

function ModelVoiceRow({ state }: { state: ReadAloudState }) {
  const [chosen, choose] = useSavedSetting("readAloud.modelVoice");
  return (
    <VoiceRow
      items={state.voices.map((voice) => ({
        value: voice.id,
        label: voice.name,
        note: voice.language,
      }))}
      value={chosen ?? state.voices[0]?.id ?? null}
      onChange={choose}
    />
  );
}

function UnavailableRow({
  status,
  machine,
}: {
  status: ReadAloudStatus | undefined;
  machine: string;
}) {
  const reason = status?.status === "unavailable" ? status.reason : "not-connected";
  return (
    <SettingsRow
      name="Voice"
      description={unavailableLines[reason]}
      note={reason === "no-read-aloud" && <UpdateHere machine={machine} />}
      control={() => null}
    />
  );
}

function ModelRow({ source, state }: { source: ReadAloudSource; state: ReadAloudState }) {
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<Outcome<void>>) {
    setFailure(null);
    setBusy(true);
    const outcome = await action();
    setBusy(false);
    if (!outcome.ok) setFailure(outcome.failure.message);
  }
  const { model, engine } = state;
  const { download } = model;
  const facts = `${model.name} · ${formatSize(model.bytes)} · ${model.licence}`;
  const line =
    download.state === "downloading"
      ? `Downloading, ${downloadPercent(download.received, download.total)}%`
      : download.state === "ready"
        ? engine.state === "failed"
          ? `Downloaded. The voice failed: ${engine.message}`
          : "Downloaded"
        : download.state === "failed"
          ? `The download failed: ${download.message}`
          : "Not downloaded";
  return (
    <SettingsRow
      name="Model"
      description={
        <>
          <span className="block">
            <Revealed text={facts} />
          </span>
          <span className="block">
            <Revealed text={line} />
          </span>
        </>
      }
      failure={failure}
      control={() =>
        download.state === "downloading" ? (
          <Button disabled={busy} onClick={() => void run(() => source.cancelDownload())}>
            Cancel
          </Button>
        ) : download.state === "ready" ? (
          <Button disabled={busy} onClick={() => void run(() => source.deleteModel())}>
            Remove
          </Button>
        ) : (
          <Button disabled={busy} onClick={() => void run(() => source.download())}>
            {download.state === "failed" ? "Try again" : "Download"}
          </Button>
        )
      }
    />
  );
}
