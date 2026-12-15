import {
  cloudKeySchema,
  cloudModelSchema,
  customAddressSchema,
  type CloudProvider,
  type ModelDownload,
} from "@whaleshark/protocol";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { chooseSpeechUse, shownProvider, useSpeechChoices } from "../dictation/place";
import { useCloudActions } from "../dictation/cloud-actions";
import { dictationMessage, downloadPercent, providerNames } from "../dictation/display";
import { useDictationSource, type CloudSettings } from "../dictation/source";
import type { Outcome } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";
import { SettingsRow } from "./SettingsGroup";

type Entry = CloudSettings["providers"][number];
export type Prompt =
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

export function providerLabel(provider: CloudProvider) {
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
              Enter a base URL. The server adds /audio/transcriptions. Use HTTPS for a public host,
              or HTTP or HTTPS for loopback on the computer that runs it.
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
                      : "Use 1 to 2,048 characters.",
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
                    : "Use 1 to 200 ASCII letters, digits or . _ / : -",
                (value) => source.configure({ cloudModels: { [entry.id]: value } }),
              )
            }
          />
        )}
      />
      <SettingsRow
        name="Key"
        description={entry.keySet ? `Saved on ${machine}` : "No key"}
        failure={error("key") ?? error("remove")}
        control={() => (
          <div className="flex gap-2">
            <Button
              focusableWhenDisabled
              disabled={pending}
              onClick={(event) => show({ kind: "key", provider: entry.id }, event.currentTarget)}
            >
              Set key…
            </Button>
            {entry.keySet && (
              <Button
                focusableWhenDisabled
                disabled={pending}
                onClick={(event) =>
                  show({ kind: "remove", provider: entry.id }, event.currentTarget)
                }
              >
                Remove key
              </Button>
            )}
          </div>
        )}
      />
      <SettingsRow
        name="Consent"
        description={entry.consented ? "Allowed" : "Not allowed"}
        failure={error("consent")}
        control={() =>
          entry.consented ? (
            <Button
              focusableWhenDisabled
              disabled={pending}
              onClick={() =>
                void run("consent", entry.id, () =>
                  source.consent({ provider: entry.id, given: false }),
                )
              }
            >
              Withdraw
            </Button>
          ) : (
            <Button
              focusableWhenDisabled={pending}
              disabled={pending || !ready}
              onClick={(event) =>
                show(
                  {
                    kind: "consent",
                    provider: entry.id,
                    ...(custom && { address: cloud.customAddress! }),
                  },
                  event.currentTarget,
                )
              }
            >
              Allow…
            </Button>
          )
        }
      />
    </>
  );
}

export function CloudDialog({
  prompt,
  machine,
  keySet,
  close,
  submit,
  opener,
}: {
  prompt: Prompt;
  machine: string;
  keySet: boolean;
  close: () => void;
  submit: (key?: string) => void;
  opener: HTMLElement | null;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const clearOnDismiss = useCallback((field: HTMLInputElement | null) => {
    password.current = field;
    if (field)
      return () => {
        field.value = "";
      };
  }, []);
  const [invalid, setInvalid] = useState(false);
  const name = providerNames[prompt.provider];
  const consent = prompt.kind === "consent";
  const setting = prompt.kind === "key";
  const title = consent
    ? `Send dictation to ${name}?`
    : setting
      ? `Set the ${name} key`
      : `Remove the ${name} key from ${machine}?`;
  function confirm() {
    if (!setting) return submit();
    const field = password.current!;
    const key = field.value.trim();
    field.value = "";
    if (!cloudKeySchema.safeParse(key).success) {
      setInvalid(true);
      field.focus();
      return;
    }
    submit(key);
  }
  return (
    <Dialog
      open
      title={title}
      initialFocus={setting ? password : cancel}
      finalFocus={() => opener}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <Button ref={cancel} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={confirm}>
            {consent ? "Allow" : setting ? "Save" : "Remove"}
          </Button>
        </>
      }
    >
      {setting && (
        <>
          <label>
            API key
            <Input
              type="password"
              ref={clearOnDismiss}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalid}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  confirm();
                }
              }}
            />
          </label>
          {invalid && (
            <p role="alert" className="text-error">
              Use 1 to 1,024 printable ASCII characters without spaces.
            </p>
          )}
        </>
      )}
      {consent && (
        <>
          <p>
            When you dictate with {name}, {machine} sends your recorded audio and the terms of your
            word list to {name} to be transcribed, with the key saved on {machine}. {name}'s own
            terms apply to what it receives. Silence is removed first. No audio or word list is sent
            until you dictate.
          </p>
          {prompt.address && (
            <>
              <p className="font-code whitespace-pre-wrap wrap-anywhere">{prompt.address}</p>
              {keySet && <p>The saved Custom key will be sent to this address when dictating.</p>}
            </>
          )}
        </>
      )}
    </Dialog>
  );
}

/**
 * The cloud settings of one connection, as rows: the provider this app uses there, its model, key and
 * consent. With `setup`, it starts by asking for whatever the provider still needs.
 */
export function Transcription({
  cloud,
  machine,
  machineId,
  setup = false,
}: {
  cloud: CloudSettings;
  /** The connection's name, as used in a sentence. */
  machine: string;
  machineId: string;
  setup?: boolean;
}) {
  const source = useDictationSource();
  const { uses } = useSpeechChoices();
  const [prompt, setPrompt] = useState<Prompt & { opener: HTMLElement | null }>();
  const { run, clearFailure } = useCloudActions();
  const shown = shownProvider(uses[machineId], cloud);
  const entry = cloud.providers.find((item) => item.id === shown);
  const showing = cloud.providers.find((item) => item.id === prompt?.provider);
  const settingUp = useRef(setup);

  function show(next: Prompt, from: HTMLElement | null) {
    clearFailure();
    setPrompt({ ...next, opener: from });
  }

  function askNext(provider: CloudProvider) {
    const status = source.state();
    const now = status.status === "available" ? status.state.cloud : undefined;
    const item = now?.providers.find((candidate) => candidate.id === provider);
    if (!now || !item) return;
    if (!item.keySet) return show({ kind: "key", provider }, null);
    settingUp.current = false;
    if (item.consented || !item.model || (provider === "custom" && !now.customAddress)) return;
    show(
      {
        kind: "consent",
        provider,
        ...(provider === "custom" && { address: now.customAddress! }),
      },
      null,
    );
  }

  const started = useRef(false);
  useEffect(() => {
    if (started.current || !setup) return;
    started.current = true;
    askNext(shown);
  });

  function submit(key?: string) {
    if (!prompt) return;
    const { provider } = prompt;
    setPrompt(undefined);
    if (prompt.kind === "key" && key)
      void run("key", provider, () => source.setKey({ provider, key })).then((saved) => {
        if (saved && settingUp.current) askNext(provider);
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
        name="Provider"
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
              chooseSpeechUse(machineId, { cloud: true, provider });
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
          prompt={prompt}
          machine={machine}
          keySet={showing.keySet}
          close={() => {
            settingUp.current = false;
            setPrompt(undefined);
          }}
          submit={submit}
          opener={prompt.opener}
        />
      )}
    </>
  );
}
