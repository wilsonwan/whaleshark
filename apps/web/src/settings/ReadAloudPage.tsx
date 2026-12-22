import { useState, useSyncExternalStore } from "react";
import { downloadPercent, formatSize } from "../dictation/display";
import { computerOf, connectionTo, isConnected, oncePerComputer } from "../machines";
import { useMachines } from "../machines/context";
import {
  deviceVoice,
  speeds,
  usePlayerState,
  useReadAloud,
  useDeviceVoices,
  voiceFor,
  speedLabel,
  unavailableLines,
  type ReadAloudSource,
  type ReadAloudStatus,
} from "../read-aloud";
import { useSavedSetting } from "../saved-settings/store";
import type { Outcome } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { Select, type SelectItem } from "../ui/Select";
import { Switch } from "../ui/Switch";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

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

export function ReadAloudPage() {
  const tools = useReadAloud();
  const { machines } = useMachines();
  const [chosenFrom, setFrom] = useSavedSetting("readAloud.from");
  const [modelVoice, setModelVoice] = useSavedSetting("readAloud.modelVoice");
  const [ownVoice, setOwnVoice] = useSavedSetting("readAloud.deviceVoice");
  const [speed, setSpeed] = useSavedSetting("readAloud.speed");
  const [skipCode, setSkipCode] = useSavedSetting("readAloud.skipCode");
  const deviceVoices = useDeviceVoices();
  const player = usePlayerState();
  const connections = oncePerComputer(
    machines.filter((machine) => machine.active),
    isConnected,
  ).toSorted((a, b) => Number(b.kind === "local") - Number(a.kind === "local"));
  const fromItems: SelectItem<string>[] = [
    ...connections.map((machine) => ({
      value: computerOf(machine),
      label: machine.kind === "local" ? "This computer's model" : `${machine.name}'s model`,
      ...(machine.kind === "local" && { note: machine.name }),
    })),
    ...(deviceVoices.length ? [{ value: deviceVoice, label: "This device's voice" }] : []),
  ];
  const chosen = connectionTo(chosenFrom, connections, isConnected);
  const wanted = chosen ? computerOf(chosen) : chosenFrom;
  const from = fromItems.some((item) => item.value === wanted) ? wanted : fromItems[0]?.value;
  const source = from && from !== deviceVoice ? tools?.sourceFor(from) : undefined;
  const status = useStatus(source);
  const state = status?.status === "available" ? status.state : undefined;
  const voiceItems: SelectItem<string>[] =
    from === deviceVoice
      ? deviceVoices.map((voice) => ({
          value: voice.voiceURI,
          label: voice.name,
          note: voice.localService ? voice.lang : `${voice.lang}, online`,
        }))
      : (state?.voices.map((voice) => ({
          value: voice.id,
          label: voice.name,
          note: voice.language,
        })) ?? []);
  const voice =
    from === deviceVoice
      ? (voiceFor(deviceVoices, ownVoice)?.voiceURI ?? null)
      : (modelVoice ?? voiceItems[0]?.value ?? null);
  const ready = from === deviceVoice ? voice !== null : state?.model.download.state === "ready";
  const sampling = player?.target?.item === sampleTarget.item;
  const playing = sampling && player?.status !== "idle";

  return (
    <SettingsPageBody>
      <p className="text-muted">
        Replies are read aloud with the voice chosen here, in this app. Text is read only by the
        connection or device chosen.
      </p>
      <SettingsGroup title="Voice">
        <SettingsRow
          name="Voice from"
          description={
            fromItems.length === 0 ? "No connection or voice of this device is available." : null
          }
          control={(id) => (
            <Select
              aria-labelledby={id}
              items={fromItems}
              value={from ?? null}
              disabled={!fromItems.length}
              onValueChange={setFrom}
              className="w-64"
            />
          )}
        />
        {source && <ModelRow source={source} status={status} />}
        <SettingsRow
          name="Voice"
          description={
            from === deviceVoice && deviceVoices.length > 0 && voice === null
              ? "No voice on this device works without the network. Choose one to use it."
              : null
          }
          control={(id) => (
            <Select
              aria-labelledby={id}
              items={voiceItems}
              value={voice}
              disabled={!voiceItems.length}
              onValueChange={from === deviceVoice ? setOwnVoice : setModelVoice}
              className="w-64"
            />
          )}
        />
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
          description="Code blocks are passed over. Code inside a sentence is still read."
          control={(id) => (
            <Switch aria-labelledby={id} checked={skipCode} onCheckedChange={setSkipCode} />
          )}
        />
        <SettingsRow
          name="Sample"
          failure={sampling && player?.status === "idle" ? player.failure : null}
          control={() => (
            <Button
              disabled={!tools || !from || (!ready && !playing)}
              onClick={() => {
                if (!tools || !from) return;
                if (playing) return tools.player.stop();
                tools.player.play({
                  target: sampleTarget,
                  units: [{ text: sampleText, leaf: 0 }],
                  from,
                  voice,
                  speed,
                });
              }}
            >
              {playing ? "Stop" : "Play a sample"}
            </Button>
          )}
        />
      </SettingsGroup>
    </SettingsPageBody>
  );
}

function ModelRow({
  source,
  status,
}: {
  source: ReadAloudSource;
  status: ReadAloudStatus | undefined;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<Outcome<void>>) {
    setFailure(null);
    setBusy(true);
    const outcome = await action();
    setBusy(false);
    if (!outcome.ok) setFailure(outcome.failure.message);
  }
  if (!status || status.status !== "available")
    return (
      <SettingsRow
        name="Model"
        description={
          unavailableLines[status?.status === "unavailable" ? status.reason : "subscribing"]
        }
        control={() => null}
      />
    );
  const { model, engine } = status.state;
  const { download } = model;
  const facts = `${model.name} · ${formatSize(model.bytes)} · ${model.licence}`;
  const line =
    download.state === "downloading"
      ? `Downloading, ${downloadPercent(download.received, download.total)}%`
      : download.state === "ready"
        ? engine.state === "failed"
          ? `Downloaded. The voice failed: ${engine.message}`
          : "Downloaded. It runs on this connection, and unloads when idle."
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
