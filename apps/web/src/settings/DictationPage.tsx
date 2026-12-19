import { Button as BaseButton } from "@base-ui/react/button";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { dictationDevices, type DictationDevice, type DictationModel } from "@whaleshark/protocol";
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  deviceLine,
  dictationMessage,
  dictationShortcut,
  downloadNews,
  downloadPercent,
  formatSize,
  shortcutModeLabels,
  shortcutModeLines,
  shortcutModes,
  unavailableLines,
} from "../dictation/display";
import { loadMicrophone, saveMicrophone } from "../dictation/microphone";
import { setSendRecordings, useSendRecordings } from "../dictation/send-recordings";
import { Select, type SelectItem } from "../ui/SearchSelect";
import { useShortcutMode } from "../dictation/shortcut-mode";
import {
  DictationProvider,
  useDictation,
  useDictationSource,
  type DictationSource,
  type MachineDictation,
} from "../dictation/source";
import { inSentence } from "../machines/name";
import type { Outcome } from "../sessions/project-actions";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx, disabledLook } from "../ui/classes";
import { Dialog, DialogClose } from "../ui/Dialog";
import { KeyHint } from "../ui/KeyHint";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { providerLabel, Transcription } from "./Transcription";
import { SpeechMachineGroup, useSpeechPlace } from "./SpeechPlace";
import { chooseSpeechUse, shownProvider, speechEngine, useSpeechChoices } from "../dictation/place";
import { localMachine } from "../desktop/server";
import { openSettings } from "../shell/overlays";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { getModelSetting, settingNameMark } from "./reveal";

const deviceLabels: Record<DictationDevice, string> = { auto: "Auto", gpu: "GPU", cpu: "CPU" };
const deviceOptions = dictationDevices.map((device) => ({
  value: device,
  label: deviceLabels[device],
}));
const modeOptions = shortcutModes.map((mode) => ({ value: mode, label: shortcutModeLabels[mode] }));

export function DictationPage() {
  const own = useDictationSource();
  const { machines, statuses, runsOn, shown } = useSpeechPlace();
  return (
    <SettingsPageBody>
      {machines.length > 1 && (
        <SpeechMachineGroup machines={machines} statuses={statuses} runsOn={runsOn} />
      )}
      <DictationProvider source={shown?.source ?? own}>
        <ConnectionDictation machineId={shown?.id ?? localMachine} name={shown?.name} />
      </DictationProvider>
    </SettingsPageBody>
  );
}

function ConnectionDictation({ machineId, name }: { machineId: string; name?: string }) {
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
        <p role="status" className="text-muted empty:hidden">
          {dictation.status === "unavailable" ? unavailableLines[dictation.reason] : null}
        </p>
      </div>
      {dictation.status === "available" ? (
        <DictationControls
          key={machineId}
          state={dictation.state}
          source={source}
          machine={machine}
          machineId={machineId}
        />
      ) : (
        <OptionsGroup />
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
        description="Terms to spell right, yours and each project's"
        control={() => <Button onClick={() => openSettings("word-list")}>Edit…</Button>}
      />
      {children}
      <SendRecordingsRow />
    </SettingsGroup>
  );
}

function SendRecordingsRow() {
  const on = useSendRecordings();
  return (
    <SettingsRow
      name="Send recordings as they are"
      description="For models that can hear. Others still get text."
      control={(id) => (
        <Switch aria-labelledby={id} checked={on} onCheckedChange={setSendRecordings} />
      )}
    />
  );
}

const useOptions = [
  { value: "local", label: "Local model" },
  { value: "cloud", label: "Cloud" },
] as const;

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
  machineId,
}: {
  /** The connection's name, as used in a sentence. */
  machine: string;
  machineId: string;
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

  const downloading = state.models.find((model) => model.download.state === "downloading");
  const use = useSpeechChoices().uses[machineId];
  const { cloud } = state;
  const onCloud = !!cloud && !!use?.cloud;
  const provider = cloud && providerLabel(shownProvider(use, cloud));
  const reach =
    !cloud || !onCloud
      ? `Sound goes to ${machine} and no further.`
      : speechEngine(use, cloud) === "local"
        ? `Until ${provider} has a key and is allowed, the local model on ${machine} is used.`
        : `Sound goes to ${machine}, and from there to ${provider}.`;

  return (
    <>
      <div aria-live="polite" className="sr-only">
        <p key={news.count}>{news.text}</p>
      </div>
      <SettingsGroup title={`On ${machine}, use`}>
        {cloud && (
          <SettingsRow
            name="Engine"
            control={(id) => (
              <SegmentedControl
                aria-labelledby={id}
                options={useOptions}
                value={onCloud ? "cloud" : "local"}
                onValueChange={(next) =>
                  chooseSpeechUse(machineId, { ...use, cloud: next === "cloud" })
                }
              />
            )}
          />
        )}
        <p className="px-3.5 py-1.5 text-small text-muted wrap-anywhere">{reach}</p>
        {onCloud ? (
          <Transcription cloud={cloud} machine={machine} machineId={machineId} />
        ) : (
          <>
            <SettingsRow
              name="Compute device"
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
        <SettingsGroup title="Models">
          <RadioGroup
            aria-label="Model"
            value={state.model}
            onValueChange={(model) => {
              if (typeof model === "string") void run({ model }, () => source.configure({ model }));
            }}
            className="overflow-x-auto"
          >
            <table className="w-full border-collapse text-left text-small">
              <thead className="text-muted">
                <tr className="">
                  <Heading>Model</Heading>
                  <Heading>Size</Heading>
                  <Heading>Languages</Heading>
                  <Heading tip="Whether the model can be given a list of terms to spell right.">
                    Word list
                  </Heading>
                  <Heading tip="Live text shows words as you speak. Other models show text at each pause.">
                    Live text
                  </Heading>
                  <Heading>Licence</Heading>
                  <Heading>Download</Heading>
                </tr>
              </thead>
              <tbody className="">
                {state.models.map((model, index) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    isDefault={index === 0}
                    chosen={model.id === state.model}
                    otherDownload={
                      downloading && downloading.id !== model.id ? downloading : undefined
                    }
                    dictating={state.dictating}
                    pending={pending.some((entry) => isModel(entry.place, model.id))}
                    failure={failure && isModel(failure.place, model.id) ? failure.message : null}
                    buttonRef={(button) => {
                      if (button) actionButtons.current.set(model.id, button);
                      else actionButtons.current.delete(model.id);
                    }}
                    onAction={() => {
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
                ))}
              </tbody>
            </table>
          </RadioGroup>
        </SettingsGroup>
      )}
      <OptionsGroup>
        <SettingsRow
          name="Clean-up by model"
          description={
            <span className="block whitespace-normal">
              With a word list, the title writer (or the session's agent when no title writer is
              set) may receive each piece of text. If the title writer is Model API, the text goes
              to the API address in Agents. Only swaps for listed terms are accepted. This counts
              towards model usage. Changes apply from the next recording.
              {state.cleanUp === undefined && " Update the server to use clean-up by model."}
            </span>
          }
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
  const [chosen, choose] = useState(loadMicrophone);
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
      description={missing ? "Saved microphone unavailable. Using System default." : undefined}
      control={(id) => (
        <Select
          aria-labelledby={id}
          key={missing ? "fallback" : "available"}
          className="max-w-60"
          items={[{ value: "", label: "System default" }, ...(inputs ?? [])]}
          value={missing || !inputs ? "" : chosen}
          onValueChange={(next) => {
            choose(next);
            saveMicrophone(next);
          }}
        />
      )}
    />
  );
}

function ShortcutRow() {
  const [mode, setMode] = useShortcutMode();
  return (
    <SettingsRow
      name="Shortcut mode"
      description={shortcutModeLines[mode]}
      control={(id) => (
        <div className="flex items-center gap-2">
          <KeyHint>{dictationShortcut}</KeyHint>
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

function Heading({ tip, children }: { tip?: string; children: string }) {
  return (
    <th scope="col" className="px-3.5 py-2 font-medium whitespace-nowrap">
      {tip ? (
        <Tooltip content={tip}>
          <span tabIndex={0} className="underline decoration-dotted underline-offset-2">
            {children}
          </span>
        </Tooltip>
      ) : (
        children
      )}
    </th>
  );
}

function DownloadState({ model }: { model: DictationModel }) {
  const { download, name } = model;
  switch (download.state) {
    case "absent":
      return <span className="text-muted">Not downloaded</span>;
    case "ready":
      return <span className="text-muted">Downloaded</span>;
    case "failed":
      return <span className="text-error [overflow-wrap:anywhere]">{download.message}</span>;
    case "downloading": {
      const percent = downloadPercent(download.received, download.total);
      const of = formatSize(download.total > 0 ? download.total : model.bytes);
      return (
        <span className="flex flex-col gap-1">
          <span className="text-muted">{`Downloading ${percent}% of ${of}`}</span>
          <progress
            aria-label={`Download of ${name}`}
            max={100}
            value={percent}
            className="h-1.5 w-full accent-accent"
          />
        </span>
      );
    }
  }
}

const actionText = {
  absent: (name: string) => ({ text: "Download", label: `Download ${name}` }),
  downloading: (name: string) => ({ text: "Cancel", label: `Cancel download of ${name}` }),
  ready: (name: string) => ({ text: "Delete", label: `Delete ${name}` }),
  failed: (name: string) => ({ text: "Try again", label: `Try again to download ${name}` }),
} as const;

function ModelRow({
  model,
  isDefault,
  chosen,
  otherDownload,
  dictating,
  pending,
  failure,
  buttonRef,
  onAction,
}: {
  model: DictationModel;
  isDefault: boolean;
  chosen: boolean;
  otherDownload: DictationModel | undefined;
  dictating: boolean;
  pending: boolean;
  failure: string | null;
  buttonRef: (button: HTMLButtonElement | null) => void;
  onAction: () => void;
}) {
  const nameId = useId();
  const { state } = model.download;
  const { text, label } = actionText[state](model.name);
  const startsDownload = state === "absent" || state === "failed";
  const blockedBy =
    startsDownload && otherDownload
      ? `Wait for ${otherDownload.name} to finish downloading`
      : state === "ready" && dictating
        ? "Wait for the dictation to end"
        : null;
  return (
    <tr className="align-top">
      <td className="px-3.5 py-2">
        <span className="flex items-center gap-2">
          <Radio.Root
            value={model.id}
            aria-labelledby={nameId}
            className={cx(
              "flex size-3.5 shrink-0 items-center justify-center rounded-full border border-line-strong bg-elevated",
              "transition-colors data-checked:border-accent",
            )}
          >
            <Radio.Indicator className="size-1.5 rounded-full bg-accent data-unchecked:hidden" />
          </Radio.Root>
          <span className="flex min-w-0 flex-col items-start gap-1">
            <span id={nameId} className="font-medium">
              {model.name}
            </span>
            {isDefault ? <Badge>Default</Badge> : null}
          </span>
        </span>
      </td>
      <td className="px-3.5 py-2 whitespace-nowrap">{formatSize(model.bytes)}</td>
      <td className="px-3.5 py-2">{model.languages}</td>
      <td className="px-3.5 py-2">{model.wordList ? "Yes" : "No"}</td>
      <td className="px-3.5 py-2">{model.liveText ? "Yes" : "At each pause"}</td>
      <td className="px-3.5 py-2">{model.licence}</td>
      <td
        className="w-48 px-3.5 py-2"
        {...(chosen && startsDownload && { [settingNameMark]: getModelSetting })}
      >
        <span className="flex flex-col items-start gap-1.5">
          <DownloadState model={model} />
          <WhyDisabled reason={blockedBy}>
            <BaseButton
              ref={buttonRef}
              aria-label={label}
              disabled={blockedBy !== null || pending}
              focusableWhenDisabled
              onClick={onAction}
              className={cx(
                "inline-flex items-center rounded-md border border-line-strong bg-elevated px-2.75 py-1.25",
                "text-small font-medium whitespace-nowrap text-primary transition-colors select-none",
                "not-data-disabled:hover:bg-hover",
                disabledLook,
              )}
            >
              {text}
            </BaseButton>
          </WhyDisabled>
          <span role="alert" className="text-error [overflow-wrap:anywhere] empty:hidden">
            {failure}
          </span>
        </span>
      </td>
    </tr>
  );
}

function WhyDisabled({ reason, children }: { reason: string | null; children: ReactElement }) {
  return (
    <BaseTooltip.Root disabled={reason === null}>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side="bottom" sideOffset={6} className="z-50">
          <BaseTooltip.Popup className="floating-layer max-w-80 rounded-md px-2 py-1 text-small">
            {reason}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
