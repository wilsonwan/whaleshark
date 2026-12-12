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
import { dictationMessage, downloadPercent, providerNames } from "../dictation/display";
import { useDictationSource, type CloudSettings } from "../dictation/source";
import type { Outcome } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { SettingsGroup, SettingsRow } from "./SettingsGroup";

type Provider = CloudSettings["provider"];
type Entry = CloudSettings["providers"][number];
type Action = "choice" | "remove" | "key" | "consent" | "fallback";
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
  phase: "editing" | "saving" | "waiting" | "refused";
  error?: string;
}

function useField(saved: string | null) {
  const [edit, setEdit] = useState<Edit>();
  const changed = edit && edit.text !== saved;
  if (edit?.phase === "waiting" && !changed) setEdit(undefined);
  const saving = edit?.phase === "saving" || edit?.phase === "waiting";
  async function save(
    validate: (value: string) => string | undefined,
    send: (value: string) => Promise<Outcome<void>>,
    onSuccess?: () => void,
  ) {
    if (!edit || saving) return;
    if (!changed) return setEdit(undefined);
    const error = validate(edit.text);
    if (error) return setEdit({ ...edit, phase: "refused", error });
    setEdit({ ...edit, phase: "saving" });
    const reply = await send(edit.text);
    if (reply.ok) onSuccess?.();
    setEdit(
      reply.ok
        ? { ...edit, phase: "waiting", error: undefined }
        : { ...edit, phase: "refused", error: dictationMessage(reply.failure.message) },
    );
  }
  return {
    props: {
      value: edit?.text ?? saved ?? "",
      readOnly: saving,
      onValueChange: (text: string) => setEdit({ text, phase: "editing" }),
      "aria-invalid": !!edit?.error,
    },
    failure: edit?.error,
    dirty: !!changed || saving,
    save,
  };
}

function ProviderFields({
  entry,
  cloud,
  pending,
  setup,
  choose,
  show,
  run,
  error,
}: {
  entry: Entry;
  cloud: CloudSettings;
  pending: boolean;
  setup: boolean;
  choose: (provider: Provider, opener?: HTMLElement) => void;
  show: (prompt: Prompt, opener: HTMLElement) => void;
  run: (place: Action, action: () => Promise<Outcome<void>>, then?: Provider) => Promise<void>;
  error: (place: Action) => string | undefined;
}) {
  const source = useDictationSource();
  const model = useField(entry.model);
  const address = useField(cloud.customAddress);
  const custom = entry.id === "custom";
  const ready = custom && !!entry.model && !!cloud.customAddress && !model.dirty && !address.dirty;
  const [renew, setRenew] = useState(false);
  useEffect(() => {
    if (ready && !pending && (setup || renew)) {
      setRenew(false);
      choose("custom");
    }
  }, [ready, setup, renew, choose, pending]);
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
                  void run("fallback", () => source.configure({ cloudFallback }))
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
  const [failure, setFailure] = useState<{ place: Action; message: string }>();
  const [pending, setPending] = useState(false);
  const request = useRef<{ custom: boolean } | null>(null);
  const radios = useRef(new Map<Provider, HTMLElement>());

  const selected = cloud.providers.find((item) => item.id === cloud.provider);
  const editing = setup ? cloud.providers.find((item) => item.id === "custom") : selected;
  const showing = cloud.providers.find((item) => item.id === prompt?.provider);

  useLayoutEffect(() => {
    function reset() {
      request.current = null;
      setPending(false);
      setSetup(false);
      setPrompt(undefined);
      setFailure(undefined);
    }
    let previous = source.state();
    const stop = source.subscribe(() => {
      const status = source.state();
      const before = previous.status === "available" ? previous.state.cloud : undefined;
      const next = status.status === "available" ? status.state.cloud : undefined;
      previous = status;
      if (!next || next.provider !== before?.provider) {
        reset();
        setGeneration((n) => n + 1);
      } else if (next.customAddress !== before.customAddress) {
        if (request.current?.custom) reset();
        else setPrompt((current) => (current?.provider === "custom" ? undefined : current));
      }
    });
    return () => {
      stop();
      reset();
      setGeneration((n) => n + 1);
    };
  }, [source]);

  const error = (place: Action) => (failure?.place === place ? failure.message : undefined);
  function show(next: Prompt, from: HTMLElement | null) {
    setFailure(undefined);
    setPrompt({ ...next, opener: from });
  }

  async function run(place: Action, action: () => Promise<Outcome<void>>, then?: Provider) {
    if (request.current) return;
    const token = { custom: prompt?.provider === "custom" || cloud.provider === "custom" };
    request.current = token;
    setPending(true);
    setFailure(undefined);
    setPrompt(undefined);
    setSetup(false);
    let reply = await action();
    if (request.current !== token) return;
    if (reply.ok && then && then !== cloud.provider) {
      reply = await source.configure({ provider: then });
      if (request.current !== token) return;
    }
    request.current = null;
    setPending(false);
    if (!reply.ok)
      setFailure({
        place,
        message:
          place === "key"
            ? "Could not save the key."
            : place === "remove"
              ? "Could not remove the key."
              : dictationMessage(reply.failure.message),
      });
  }

  function choose(provider: Provider, from?: HTMLElement) {
    const target = cloud.providers.find((item) => item.id === provider);
    setFailure(undefined);
    if (provider === "custom" && (!cloud.customAddress || !target?.model)) {
      setSetup(true);
      return;
    }
    setSetup(false);
    if (provider === "local" || target?.consented) {
      if (provider !== cloud.provider) void run("choice", () => source.configure({ provider }));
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
    if (prompt.kind === "key" && key) void run("key", () => source.setKey({ provider, key }));
    if (prompt.kind === "remove") void run("remove", () => source.removeKey({ provider }));
    if (prompt.kind === "consent") {
      const { address } = prompt;
      void run(
        provider === cloud.provider ? "consent" : "choice",
        () => source.consent({ provider, given: true, ...(address && { address }) }),
        provider,
      );
    }
  }

  return (
    <SettingsGroup title="Transcription">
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
          pending={pending}
          setup={setup}
          choose={choose}
          show={show}
          run={run}
          error={error}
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
