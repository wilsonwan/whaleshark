import { useEveryTarget } from "./scope";
import { ShortWriterRows, writerSummary } from "./TitleWriter";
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
import { cx, fieldLook } from "../ui/classes";
import { Dialog, DialogClose } from "../ui/Dialog";
import { KeyHint } from "../ui/KeyHint";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { Revealed } from "../ui/Revealed";
import { RecognitionRows } from "./RecognitionRows";
import { Microphones } from "./Microphones";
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
  const [enabled, setEnabled] = useSavedSetting("dictation.enabled");
  return (
    <SettingsPageBody>
      <SettingsGroup label="Dictation on this device">
        <SettingsRow
          name="Enable dictation"
          description="Turn off to hide recording controls and disable dictation shortcuts on this device."
          control={(id) => (
            <Switch aria-labelledby={id} checked={enabled} onCheckedChange={setEnabled} />
          )}
        />
      </SettingsGroup>
      {enabled && <DictationOptions />}
    </SettingsPageBody>
  );
}

function DictationOptions() {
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
      <>
        <SettingsGroup label="Dictate with">
          <SpeechRows places={places} />
        </SettingsGroup>
        <OptionsGroup />
      </>
    );
  return (
    <DictationProvider source={machine?.source ?? own}>
      <ConnectionDictation
        machineId={machine ? computerOf(machine) : localMachine}
        name={machine?.name}
        places={places}
      />
    </DictationProvider>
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
      <Microphones />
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
  const targets = useEveryTarget();
  const selected = (places.choice.cloud ? places.cloud : places.model).machine;
  const target =
    targets.find((t) => t.machine === selected?.id) ??
    (targets.length === 1 ? targets[0] : undefined);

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
        ) : null}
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
      <RecognitionRows state={state} cloud={onCloud}>
        <>
          <SettingsRow
            name="Run the model on"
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
      </RecognitionRows>
      <OptionsGroup>
        <SettingsRow
          name="Clean-up by model"
          description={
            <span className="block whitespace-normal">
              {target?.settings?.dictationWriter
                ? "The selected writer"
                : "The model that writes titles"}{" "}
              can correct dictated words. It gets the text you dictate
              {state.cleanUpInstructions !== undefined ? " and nearby draft text" : ""}, never
              audio, and may charge for usage. {writerSummary(target, "dictationWriter")}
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
      {state.cleanUpInstructions !== undefined && (
        <SettingsGroup title="Advanced">
          <CleanUpText
            key={"instructions" + state.cleanUpInstructions}
            name="Instructions"
            saved={state.cleanUpInstructions}
            limit={2000}
            save={(cleanUpInstructions) => source.configure({ cleanUpInstructions })}
          />
          {target && <ShortWriterRows target={target} field="dictationWriter" />}
          <CleanUpText
            key={"phrase" + state.correctionPhrase}
            name="Correction phrase"
            saved={state.correctionPhrase ?? ""}
            limit={100}
            save={(correctionPhrase) => source.configure({ correctionPhrase })}
          />
        </SettingsGroup>
      )}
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

function CleanUpText({
  name,
  saved,
  limit,
  save,
}: {
  name: string;
  saved: string;
  limit: number;
  save: (value: string) => Promise<Outcome<void>>;
}) {
  const [value, setValue] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const long = Array.from(value).length > limit;
  async function apply(next: string) {
    setBusy(true);
    const result = await save(next);
    setBusy(false);
    if (result.ok) setValue(next);
    setFailure(result.ok ? "" : result.failure.message);
  }
  const instructions = name === "Instructions";
  return (
    <SettingsRow
      name={name}
      description={
        instructions
          ? saved
            ? "Custom instructions"
            : "Built-in · Follow spoken corrections and fix punctuation and capitalization. Keep the language and meaning."
          : "An optional cue for a replacement, such as “make that”. Changes apply to the next recording."
      }
      control={() => null}
      failure={long ? "Use at most " + limit + " characters." : failure || null}
      below={(id) => (
        <div className="flex flex-wrap gap-2">
          <textarea
            rows={instructions ? 3 : 1}
            className={cx(fieldLook, "w-full px-3 py-2")}
            aria-labelledby={id}
            value={value}
            disabled={busy}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button disabled={busy || long || saved === value} onClick={() => void apply(value)}>
            Save
          </Button>
          <Button
            disabled={busy || (!value && !saved)}
            onClick={() => (saved ? void apply("") : setValue(""))}
          >
            {instructions ? "Use built-in instructions" : "Clear phrase"}
          </Button>
        </div>
      )}
    />
  );
}
