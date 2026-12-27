import { useCommandShortcut } from "../commands";
import { dictationDevices, type DictationDevice, type DictationModel } from "@whaleshark/protocol";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  deviceLine,
  dictationMessage,
  downloadNews,
  shortcutModeLabels,
  shortcutModeLines,
  shortcutModes,
} from "../dictation/display";
import { Select, type SelectItem } from "../ui/SearchSelect";
import {
  DictationProvider,
  useDictation,
  useDictationSource,
  type DictationSource,
  type MachineDictation,
} from "../dictation/source";
import { TryDictation } from "../dictation";
import { inSentence } from "../machines/name";
import type { Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Dialog, DialogClose } from "../ui/Dialog";
import { KeyHint } from "../ui/KeyHint";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { Revealed } from "../ui/Revealed";
import { ModelList } from "./ModelList";
import { Transcription } from "./Transcription";
import { SpeechRows, useSpeechPlaces, type SpeechPlaces } from "./SpeechPlace";
import { localMachine } from "../desktop/server";
import { showSettingsPage } from "../shell";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { computerOf } from "../machines";
import { useSavedSetting } from "../saved-settings/store";
import { UnavailableDictation } from "./UnavailableDictation";
import { UpdateHere } from "../connection";

const deviceLabels: Record<DictationDevice, string> = { auto: "Auto", gpu: "GPU", cpu: "CPU" };
const deviceOptions = dictationDevices.map((device) => ({
  value: device,
  label: deviceLabels[device],
}));
const modeOptions = shortcutModes.map((mode) => ({ value: mode, label: shortcutModeLabels[mode] }));

export function DictationPage() {
  const own = useDictationSource();
  const places = useSpeechPlaces();
  const { machine, value } = places.choice.cloud ? places.cloud : places.model;
  if (
    value === null ||
    (machine?.connected === false &&
      value === machine.id &&
      (places.choice.cloud ? places.choice.cloudComputer : places.choice.modelComputer))
  )
    return (
      <SettingsPageBody>
        <SettingsGroup label="Dictate with">
          <SpeechRows places={places} />
        </SettingsGroup>
        <OptionsGroup />
      </SettingsPageBody>
    );
  return (
    <SettingsPageBody>
      <DictationProvider source={machine?.source ?? own}>
        <ConnectionDictation
          machineId={machine ? computerOf(machine) : localMachine}
          name={machine?.name}
          places={places}
        />
      </DictationProvider>
    </SettingsPageBody>
  );
}

function ConnectionDictation({
  machineId,
  name,
  places,
}: {
  machineId: string;
  name: string | undefined;
  places: SpeechPlaces;
}) {
  const dictation = useDictation();
  const source = useDictationSource();
  const machine = inSentence(name ?? "this connection");
  return (
    <>
      <div className="contents">
        {source.sample ? (
          <p className="text-muted">
            This page shows sample data. It is not connected to a server.
          </p>
        ) : null}
      </div>
      {dictation.status === "available" ? (
        <>
          <TryDictation key={`trial ${machineId}`} />
          <DictationControls
            key={machineId}
            state={dictation.state}
            source={source}
            machine={machine}
            places={places}
          />
        </>
      ) : (
        <>
          {places.machines.length > 1 && (
            <SettingsGroup label="Dictate with">
              <SpeechRows places={places} />
            </SettingsGroup>
          )}
          {places.machines.length > 1 && dictation.reason === "no-dictation" ? null : (
            <UnavailableDictation reason={dictation.reason} />
          )}
          <OptionsGroup />
        </>
      )}
    </>
  );
}

function OptionsGroup({ children }: { children?: ReactNode }) {
  return (
    <SettingsGroup title="Options">
      <MicrophoneRow />
      <ShortcutRow />
      <SettingsRow
        name="Word list"
        description="Words to spell right, yours and each folder's"
        control={() => (
          <Button onClick={() => showSettingsPage("word-list", "dictation")}>Edit…</Button>
        )}
      />
      {children}
      <SendRecordingsRow />
    </SettingsGroup>
  );
}

function SendRecordingsRow() {
  const [on, setOn] = useSavedSetting("dictation.sendRecordings");
  return (
    <SettingsRow
      name="Send the recording as raw audio"
      description="To models that can hear. Others get only the text."
      control={(id) => <Switch aria-labelledby={id} checked={on} onCheckedChange={setOn} />}
    />
  );
}

type ActionPlace = "device" | "cleanUp" | { model: string };

interface ActionFailure {
  place: ActionPlace;
  message: string;
}

const isModel = (place: ActionPlace, id: string) => typeof place === "object" && place.model === id;

function DictationControls({
  state,
  source,
  machine,
  places,
}: {
  /** The connection's name, as used in a sentence. */
  machine: string;
  places: SpeechPlaces;
  state: MachineDictation;
  source: DictationSource;
}) {
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [pending, setPending] = useState<readonly { place: ActionPlace }[]>([]);
  const [deleting, setDeleting] = useState<DictationModel | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [news, setNews] = useState({ count: 0, text: "" });
  const actionButtons = useRef(new Map<string, HTMLButtonElement>());
  const firstModels = useRef(state.models);

  useEffect(() => {
    let before = firstModels.current;
    return source.subscribe(() => {
      const status = source.state();
      if (status.status !== "available") return;
      const said = downloadNews(before, status.state.models);
      before = status.state.models;
      if (said.length > 0) {
        setNews((last) => ({ count: last.count + 1, text: said.join(". ") }));
      }
    });
  }, [source]);

  async function run(place: ActionPlace, action: () => Promise<Outcome<void>>) {
    const entry = { place };
    setFailure(null);
    setPending((all) => [...all, entry]);
    const outcome = await action();
    setPending((all) => all.filter((other) => other !== entry));
    if (!outcome.ok) setFailure({ place, message: dictationMessage(outcome.failure.message) });
  }

  const { cloud } = state;
  const { choice, change, machines } = places;
  const onCloud = !!cloud && choice.cloud;

  return (
    <>
      <div aria-live="polite" className="sr-only">
        <p key={news.count}>{news.text}</p>
      </div>
      <SettingsGroup label="Dictate with">
        {(cloud || machines.length > 1) && <SpeechRows places={places} />}
        {onCloud ? (
          <Transcription
            cloud={cloud}
            machine={machine}
            choice={choice}
            onChoose={(provider) => change({ provider })}
          />
        ) : (
          <>
            <SettingsRow
              name="Runs on"
              control={(id) => (
                <SegmentedControl
                  aria-labelledby={id}
                  options={deviceOptions}
                  value={state.device}
                  onValueChange={(device) => void run("device", () => source.configure({ device }))}
                />
              )}
            />
            <DeviceStatus
              state={state}
              failure={failure?.place === "device" ? failure.message : null}
              onRetryGpu={() => void run("device", () => source.resetGpu())}
            />
          </>
        )}
      </SettingsGroup>
      {!onCloud && (
        <ModelList
          title={machines.length > 1 ? `Models on ${machine}` : "Models"}
          state={state}
          isPending={(id) => pending.some((entry) => isModel(entry.place, id))}
          failureOf={(id) => (failure && isModel(failure.place, id) ? failure.message : null)}
          onChoose={(model) => void run({ model }, () => source.configure({ model }))}
          buttonRef={(id, button) => {
            if (button) actionButtons.current.set(id, button);
            else actionButtons.current.delete(id);
          }}
          onAction={(model) => {
            const { id } = model;
            switch (model.download.state) {
              case "absent":
              case "failed":
                return void run({ model: id }, () => source.download(id));
              case "downloading":
                return void run({ model: id }, () => source.cancelDownload(id));
              case "ready":
                setFailure(null);
                setDeleting(model);
                return setConfirming(true);
            }
          }}
        />
      )}
      <OptionsGroup>
        <SettingsRow
          name="Clean-up by model"
          description={
            <span className="block whitespace-normal">
              The model that writes titles puts words from your word list right. It gets the text
              you dictate, and costs a little usage.
              {state.cleanUp === undefined && " The server is too old for this."}
            </span>
          }
          note={state.cleanUp === undefined ? <UpdateHere /> : undefined}
          control={(id) => (
            <Switch
              aria-labelledby={id}
              checked={state.cleanUp ?? false}
              disabled={
                state.cleanUp === undefined || pending.some(({ place }) => place === "cleanUp")
              }
              onCheckedChange={(cleanUp) =>
                void run("cleanUp", () => source.configure({ cleanUp }))
              }
            />
          )}
        />
        {failure?.place === "cleanUp" && (
          <p role="alert" className="px-3.5 py-2 text-small text-error wrap-anywhere">
            <Revealed text={failure.message} />
          </p>
        )}
      </OptionsGroup>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={deleting ? `Delete ${deleting.name}?` : ""}
        description="It will be downloaded again the next time you use it."
        finalFocus={() => (deleting && actionButtons.current.get(deleting.id)) || true}
        footer={
          <>
            <DialogClose>
              <Button>Cancel</Button>
            </DialogClose>
            <Button
              variant="primary"
              onClick={() => {
                if (!deleting) return;
                const { id } = deleting;
                setConfirming(false);
                void run({ model: id }, () => source.deleteModel(id));
              }}
            >
              Delete
            </Button>
          </>
        }
      />
    </>
  );
}

function DeviceStatus({
  state,
  failure,
  onRetryGpu,
}: {
  state: MachineDictation;
  failure: string | null;
  onRetryGpu: () => void;
}) {
  const line = deviceLine(state);
  return (
    <div className="flex flex-col items-start gap-2 px-3.5 py-1.5 text-small">
      <p
        role={line.error ? "alert" : undefined}
        className={cx("[overflow-wrap:anywhere]", line.error ? "text-error" : "text-muted")}
      >
        {line.text}
      </p>
      {line.canRetryGpu ? <Button onClick={onRetryGpu}>Try the GPU again</Button> : null}
      <p role="alert" className="text-error [overflow-wrap:anywhere] empty:hidden">
        {failure}
      </p>
    </div>
  );
}

function MicrophoneRow() {
  const { microphone } = useDictationSource();
  const [chosen, choose] = useSavedSetting("dictation.microphone");
  const [inputs, setInputs] = useState<SelectItem<string>[]>();
  useEffect(() => {
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void microphone
        .inputs()
        .catch(() => [])
        .then((devices) => {
          if (current === generation) setInputs(devices);
        });
    };
    refresh();
    const unwatch = microphone.watchInputs(refresh);
    return () => {
      generation++;
      unwatch();
    };
  }, [microphone]);
  const missing = chosen !== "" && inputs && !inputs.some((input) => input.value === chosen);
  return (
    <SettingsRow
      name="Microphone"
      description={
        missing ? "The one you chose is not connected. The system default is used." : undefined
      }
      control={(id) => (
        <Select
          aria-labelledby={id}
          key={missing ? "fallback" : "available"}
          className="max-w-60"
          items={[{ value: "", label: "System default" }, ...(inputs ?? [])]}
          value={missing || !inputs ? "" : chosen}
          onValueChange={choose}
        />
      )}
    />
  );
}

function ShortcutRow() {
  const dictationShortcut = useCommandShortcut("session.dictate");
  const [mode, setMode] = useSavedSetting("dictation.shortcut");
  return (
    <SettingsRow
      name="Shortcut mode"
      description={shortcutModeLines[mode]}
      control={(id) => (
        <div className="flex items-center gap-2">
          {dictationShortcut && <KeyHint>{dictationShortcut}</KeyHint>}
          <SegmentedControl
            aria-labelledby={id}
            options={modeOptions}
            value={mode}
            onValueChange={setMode}
          />
        </div>
      )}
    />
  );
}
