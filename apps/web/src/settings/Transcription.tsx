import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import {
  cloudKeySchema,
  cloudModelSchema,
  customAddressSchema,
  type CloudProvider,
  type ModelDownload,
} from "@whaleshark/protocol";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCloudActions, watchCloudTarget } from "../dictation/cloud-actions";
import { dictationMessage, downloadPercent, providerNames } from "../dictation/display";
import { useDictationSource, type CloudSettings } from "../dictation/source";
import type { Outcome } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { MachineCaption } from "./MachineCaption";
import { SettingsGroup, SettingsRow } from "./SettingsGroup";

type Provider = CloudSettings["provider"];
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
  prompting,
  setup,
  choose,
  show,
}: {
  entry: Entry;
  cloud: CloudSettings;
  prompting: boolean;
  setup: boolean;
  choose: (provider: Provider, opener?: HTMLElement) => void;
  show: (prompt: Prompt, opener: HTMLElement) => void;
}) {
  const source = useDictationSource();
  const { pending, run, error } = useCloudActions();
  const model = useField(entry.model, entry.id);
  const address = useField(cloud.customAddress, "address");
  const custom = entry.id === "custom";
  const ready = custom && !!entry.model && !!cloud.customAddress && !model.dirty && !address.dirty;
  const [renew, setRenew] = useState(false);
  useEffect(() => {
    if (ready && (setup || renew)) {
      setRenew(false);
      if (!pending && !prompting) choose("custom");
    }
  }, [ready, setup, renew, choose, pending, prompting]);
  return (
    <>
      {custom && (
        <SettingsRow
          name="Address"
          description={
            <span className="block whitespace-normal">
              Enter a base URL. The server adds /audio/transcriptions. Use HTTPS for a public host,
              or HTTP or HTTPS for loopback on that machine.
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
                  () => setRenew(true),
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
                () => {
                  if (custom && !entry.model) setRenew(true);
                },
              )
            }
          />
        )}
      />
      {!setup && (
        <>
          <SettingsRow
            name="Key"
            description={entry.keySet ? "Key set" : "No key"}
            failure={error("key") ?? error("remove")}
            control={() => (
              <div className="flex gap-2">
                <Button
                  focusableWhenDisabled
                  disabled={pending}
                  onClick={(event) =>
                    show({ kind: "key", provider: entry.id }, event.currentTarget)
                  }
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
            name="If the provider fails, use the local model"
            description="The local model must be downloaded"
            failure={error("fallback")}
            control={(id) => (
              <Switch
                aria-labelledby={id}
                checked={cloud.cloudFallback}
                disabled={pending}
                onCheckedChange={(cloudFallback) =>
                  void run("fallback", entry.id, () => source.configure({ cloudFallback }))
                }
              />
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
                    void run(
                      "consent",
                      entry.id,
                      () => source.consent({ provider: entry.id, given: false }),
                      "local",
                    )
                  }
                >
                  Withdraw
                </Button>
              ) : (
                <Button
                  focusableWhenDisabled={pending}
                  disabled={pending || (custom && !ready)}
                  onClick={(event) => choose(entry.id, event.currentTarget)}
                >
                  Allow…
                </Button>
              )
            }
          />
        </>
      )}
    </>
  );
}

function CloudDialog({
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
            When you dictate on {machine}, your recorded audio and the terms of your word list are
            sent to {name} to be transcribed. {name}'s own terms apply to what it receives. Silence
            is removed first. No audio or word list is sent until you dictate.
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

export function Transcription({ cloud, machine }: { cloud: CloudSettings; machine: string }) {
  const source = useDictationSource();
  const [generation, setGeneration] = useState(0);
  const [setup, setSetup] = useState(false);
  const [prompt, setPrompt] = useState<Prompt & { opener: HTMLElement | null }>();
  const { pending, run, error, clearFailure } = useCloudActions();
  const radios = useRef(new Map<Provider, HTMLElement>());

  const selected = cloud.providers.find((item) => item.id === cloud.provider);
  const editing = setup ? cloud.providers.find((item) => item.id === "custom") : selected;
  const showing = cloud.providers.find((item) => item.id === prompt?.provider);

  useLayoutEffect(() => {
    function reset() {
      setSetup(false);
      setPrompt(undefined);
      setGeneration((n) => n + 1);
    }
    const stop = watchCloudTarget(source, (target) => {
      if (target === "provider") reset();
      else setPrompt((current) => (current?.provider === "custom" ? undefined : current));
    });
    return () => {
      stop();
      reset();
    };
  }, [source]);

  function show(next: Prompt, from: HTMLElement | null) {
    clearFailure();
    setPrompt({ ...next, opener: from });
  }

  function choose(provider: Provider, from?: HTMLElement) {
    const target = cloud.providers.find((item) => item.id === provider);
    clearFailure();
    if (provider === "custom" && (!cloud.customAddress || !target?.model)) {
      setSetup(true);
      return;
    }
    setSetup(false);
    if (provider === "local" || target?.consented) {
      if (provider !== cloud.provider)
        void run("choice", provider, () => source.configure({ provider }));
      return;
    }
    show(
      {
        kind: "consent",
        provider,
        ...(provider === "custom" && { address: cloud.customAddress! }),
      },
      from ?? radios.current.get(provider) ?? null,
    );
  }

  function submit(key?: string) {
    if (!prompt) return;
    const { provider } = prompt;
    setPrompt(undefined);
    if (prompt.kind === "key" && key)
      void run("key", provider, () => source.setKey({ provider, key }));
    if (prompt.kind === "remove")
      void run("remove", provider, () => source.removeKey({ provider }));
    if (prompt.kind === "consent") {
      const { address } = prompt;
      void run(
        provider === cloud.provider ? "consent" : "choice",
        provider,
        () => source.consent({ provider, given: true, ...(address && { address }) }),
        provider === cloud.provider ? undefined : provider,
      );
    }
  }

  return (
    <SettingsGroup title="Transcription">
      <MachineCaption inset />
      <SettingsRow
        name="Where speech is transcribed"
        failure={error("choice")}
        control={(id) => (
          <RadioGroup<Provider>
            aria-labelledby={id}
            value={cloud.provider}
            onValueChange={(provider) => {
              if (!setup || provider !== "custom") choose(provider);
            }}
            disabled={pending}
            className="flex flex-col gap-2 text-small"
          >
            {(["local", ...cloud.providers.map((item) => item.id)] as const).map((provider) => (
              <label key={provider} className="flex items-center gap-2">
                <Radio.Root
                  value={provider}
                  ref={(node) => {
                    if (node) radios.current.set(provider, node);
                    else radios.current.delete(provider);
                  }}
                  className="flex size-3.5 items-center justify-center rounded-full border border-line-strong data-checked:border-accent"
                >
                  <Radio.Indicator className="size-1.5 rounded-full bg-accent data-unchecked:hidden" />
                </Radio.Root>
                {provider === "local"
                  ? "On this machine (local model)"
                  : provider === "custom"
                    ? "Custom (OpenAI-compatible)"
                    : providerNames[provider]}
              </label>
            ))}
          </RadioGroup>
        )}
      />
      {setup && (
        <SettingsRow
          name="Set up Custom"
          control={() => <Button onClick={() => setSetup(false)}>Cancel setup</Button>}
        />
      )}
      {editing && (
        <ProviderFields
          key={generation + editing.id}
          entry={editing}
          cloud={cloud}
          prompting={!!prompt}
          setup={setup}
          choose={choose}
          show={show}
        />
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
          close={() => setPrompt(undefined)}
          submit={submit}
          opener={prompt.opener}
        />
      )}
    </SettingsGroup>
  );
}
