import {
  cloudModelSchema,
  customAddressSchema,
  type CloudProvider,
  type ModelDownload,
} from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { shownProvider, type SpeechChoice } from "../dictation/place";
import { useCloudActions } from "../dictation/cloud-actions";
import { dictationMessage, downloadPercent, providerNames } from "../dictation/display";
import { useDictationSource, type CloudSettings } from "../dictation/source";
import type { Outcome } from "../sessions";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";
import { CloudDialog, ConsentRow, hasOwnKey, KeyRow } from "./CloudRows";
import { SettingsRow } from "./SettingsGroup";

type Entry = CloudSettings["providers"][number];
type Prompt =
  | { kind: "key" | "remove"; provider: CloudProvider }
  | { kind: "consent"; provider: CloudProvider; address?: string };

function VoiceDetection({ download }: { download: ModelDownload }) {
  switch (download.state) {
    case "absent":
      return "Downloads automatically on first use";
    case "ready":
      return "Downloaded";
    case "downloading":
      return (
        <span role="status">Downloading {downloadPercent(download.received, download.total)}%</span>
      );
    case "failed":
      return (
        <span role="alert" className="max-w-64 text-error wrap-anywhere">
          {dictationMessage(download.message)}
        </span>
      );
  }
}

function providerLabel(provider: CloudProvider) {
  return provider === "custom" ? "Custom (OpenAI-compatible)" : providerNames[provider];
}

interface Edit {
  text: string;
  phase: "editing" | "saving" | "refused";
  error?: string;
}

function useField(saved: string | null, field: CloudProvider | "address") {
  const source = useDictationSource();
  const [edit, setEdit] = useState<Edit>();
  const watching = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => watching.current?.(), [source]);
  const saving = edit?.phase === "saving";
  async function save(
    validate: (value: string) => string | undefined,
    send: (value: string) => Promise<Outcome<void>>,
    onSuccess?: () => void,
  ) {
    if (!edit || watching.current) return;
    const { text } = edit;
    if (text === saved) return setEdit(undefined);
    const error = validate(text);
    if (error) return setEdit({ ...edit, phase: "refused", error });
    setEdit({ text, phase: "saving" });
    let matched = false;
    let accepted = false;
    function observe() {
      const status = source.state();
      const cloud = status.status === "available" ? status.state.cloud : undefined;
      const current =
        field === "address"
          ? cloud?.customAddress
          : cloud?.providers.find((entry) => entry.id === field)?.model;
      if (current === text) matched = true;
      if (!accepted || !matched) return;
      stop();
      setEdit(undefined);
      if (current === text) onSuccess?.();
    }
    const unsubscribe = source.subscribe(observe);
    function stop() {
      unsubscribe();
      watching.current = undefined;
    }
    watching.current = stop;
    const reply = await send(text);
    if (watching.current !== stop) return;
    if (!reply.ok) {
      stop();
      setEdit({ ...edit, phase: "refused", error: dictationMessage(reply.failure.message) });
      return;
    }
    accepted = true;
    observe();
  }
  return {
    props: {
      value: edit?.text ?? saved ?? "",
      readOnly: saving,
      onValueChange: (text: string) => setEdit({ text, phase: "editing" }),
      "aria-invalid": !!edit?.error,
    },
    failure: edit?.error,
    dirty: saving || (!!edit && edit.text !== saved),
    save,
  };
}

function ProviderFields({
  entry,
  cloud,
  machine,
  show,
}: {
  entry: Entry;
  cloud: CloudSettings;
  machine: string;
  show: (prompt: Prompt, opener: HTMLElement) => void;
}) {
  const source = useDictationSource();
  const { pending, run, error } = useCloudActions();
  const model = useField(entry.model, entry.id);
  const address = useField(cloud.customAddress, "address");
  const custom = entry.id === "custom";
  const ready =
    !custom || (!!entry.model && !!cloud.customAddress && !model.dirty && !address.dirty);
  return (
    <>
      {custom && (
        <SettingsRow
          name="Address"
          description={
            <span className="block whitespace-normal">
              Without /audio/transcriptions at the end. It starts with https, or with http for a
              service on the same computer.
            </span>
          }
          failure={address.failure}
          control={(id) => (
            <Input
              {...address.props}
              aria-labelledby={id}
              disabled={pending}
              className="w-56"
              onBlur={() =>
                void address.save(
                  (text) =>
                    customAddressSchema.safeParse(text).success
                      ? undefined
                      : "Enter an address of up to 2,048 characters.",
                  (customAddress) => source.configure({ customAddress }),
                )
              }
            />
          )}
        />
      )}
      <SettingsRow
        name="Model"
        failure={model.failure}
        control={(id) => (
          <Input
            {...model.props}
            aria-labelledby={id}
            disabled={pending}
            className="w-56"
            onBlur={() =>
              void model.save(
                (text) =>
                  cloudModelSchema.safeParse(text).success
                    ? undefined
                    : "Use up to 200 letters, digits or . _ / : -",
                (value) => source.configure({ cloudModels: { [entry.id]: value } }),
              )
            }
          />
        )}
      />
      <KeyRow
        name={providerLabel(entry.id)}
        machine={machine}
        state={entry}
        other="readAloud"
        pending={pending}
        failure={error("key") ?? error("remove")}
        onAdd={(opener) => show({ kind: "key", provider: entry.id }, opener)}
        onRemove={(opener) => show({ kind: "remove", provider: entry.id }, opener)}
      />
      <ConsentRow
        consented={entry.consented}
        ready={ready}
        pending={pending}
        failure={error("consent")}
        onAllow={(opener) =>
          show(
            {
              kind: "consent",
              provider: entry.id,
              ...(custom && { address: cloud.customAddress! }),
            },
            opener,
          )
        }
        onWithdraw={() =>
          void run("consent", entry.id, () => source.consent({ provider: entry.id, given: false }))
        }
      />
    </>
  );
}

function DictationTerms({
  prompt,
  machine,
  keySet,
}: {
  prompt: Prompt;
  machine: string;
  keySet: boolean;
}) {
  const name = providerNames[prompt.provider];
  if (prompt.kind !== "consent") return null;
  return (
    <>
      <p>
        When you dictate with {name}, {machine} sends your recorded audio and the words of your word
        list to {name} to be transcribed, with the key saved on {machine}. {name}'s own terms apply
        to what it receives. Silence is removed first. No audio or word list is sent until you
        dictate.
      </p>
      {prompt.address && (
        <>
          <p className="font-code whitespace-pre-wrap wrap-anywhere">{prompt.address}</p>
          {keySet && <p>The saved Custom key will be sent to this address when dictating.</p>}
        </>
      )}
    </>
  );
}

/**
 * The cloud settings of one connection, as rows: the service this app uses, and its model, key and
 * consent there. Nothing opens until the person presses a button; adding a first key goes on to consent.
 */
export function Transcription({
  cloud,
  machine,
  choice,
  onChoose,
}: {
  cloud: CloudSettings;
  /** The connection's name, as used in a sentence. */
  machine: string;
  choice: SpeechChoice;
  onChoose: (provider: CloudProvider) => void;
}) {
  const source = useDictationSource();
  const [prompt, setPrompt] = useState<Prompt & { opener: HTMLElement | null }>();
  const { run, clearFailure } = useCloudActions();
  const shown = shownProvider(choice, cloud);
  const entry = cloud.providers.find((item) => item.id === shown);
  const showing = cloud.providers.find((item) => item.id === prompt?.provider);

  function show(next: Prompt, from: HTMLElement | null) {
    clearFailure();
    setPrompt({ ...next, opener: from });
  }

  function askConsent(provider: CloudProvider, opener: HTMLElement | null) {
    const status = source.state();
    const now = status.status === "available" ? status.state.cloud : undefined;
    const item = now?.providers.find((candidate) => candidate.id === provider);
    if (!now || !item?.keySet || item.consented || !item.model) return;
    if (provider === "custom" && !now.customAddress) return;
    show(
      {
        kind: "consent",
        provider,
        ...(provider === "custom" && { address: now.customAddress! }),
      },
      opener,
    );
  }

  function submit(key?: string) {
    if (!prompt) return;
    const { provider, opener } = prompt;
    const adding = !showing || !hasOwnKey(showing);
    setPrompt(undefined);
    if (prompt.kind === "key" && key)
      void run("key", provider, () => source.setKey({ provider, key })).then((saved) => {
        if (saved && adding) askConsent(provider, opener);
      });
    if (prompt.kind === "remove")
      void run("remove", provider, () => source.removeKey({ provider }));
    if (prompt.kind === "consent") {
      const { address } = prompt;
      void run("consent", provider, () =>
        source.consent({ provider, given: true, ...(address && { address }) }),
      );
    }
  }

  return (
    <>
      <SettingsRow
        name="Service"
        control={(id) => (
          <Select<CloudProvider>
            aria-labelledby={id}
            className="max-w-60"
            items={cloud.providers.map((item) => ({
              value: item.id,
              label: providerLabel(item.id),
            }))}
            value={shown}
            onValueChange={(provider) => {
              clearFailure();
              onChoose(provider);
            }}
          />
        )}
      />
      {entry && (
        <ProviderFields key={entry.id} entry={entry} cloud={cloud} machine={machine} show={show} />
      )}
      <SettingsRow
        name="Voice detection"
        control={() => <VoiceDetection download={cloud.voiceDetection} />}
      />
      {prompt && showing && (
        <CloudDialog
          kind={prompt.kind}
          name={providerNames[prompt.provider]}
          question={`Send dictation to ${providerNames[prompt.provider]}?`}
          machine={machine}
          state={showing}
          other="readAloud"
          close={() => setPrompt(undefined)}
          submit={submit}
          opener={prompt.opener}
        >
          <DictationTerms prompt={prompt} machine={machine} keySet={showing.keySet} />
        </CloudDialog>
      )}
    </>
  );
}
