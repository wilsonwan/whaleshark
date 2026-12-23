import {
  cloudModelSchema,
  cloudVoiceIdSchema,
  customAddressSchema,
  type ReadAloudCloud,
  type ReadAloudService,
} from "@whaleshark/protocol";
import { useEffect, useRef, useState } from "react";
import { useDictationOf, useDictationSource, useSpeechMachines } from "../dictation";
import {
  chooseVoice,
  serviceNames,
  useCloudVoice,
  voiceSettings,
  type ReadAloudSource,
} from "../read-aloud";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import type { Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";
import { CloudDialog, ConsentRow, KeyRow } from "./CloudRows";
import { SettingsRow } from "./SettingsGroup";

type ServiceState = ReadAloudCloud["services"][number];
type Step = "address" | "key" | "consent";

const serviceLabel = (service: ReadAloudService) =>
  service === "custom" ? "Custom (OpenAI-compatible)" : serviceNames[service];

/** Whether dictation holds a key for the same company on the same computer. */
function useDictationHasKey(connection: string | undefined, service: ReadAloudService) {
  const own = useDictationSource();
  const machine = useSpeechMachines().find(({ id }) => id === connection);
  const status = useDictationOf(machine?.source ?? own);
  return (
    service !== "custom" &&
    status.status === "available" &&
    !!status.state.cloud?.providers.some(({ id, keySet }) => id === service && keySet)
  );
}

function useSteps() {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ step: Step; message: string } | null>(null);
  return {
    pending,
    failureOf: (step: Step) => (failure?.step === step ? failure.message : null),
    clear: () => setFailure(null),
    run: async (step: Step, action: () => Promise<Outcome<void>>) => {
      setFailure(null);
      setPending(true);
      const reply = await action();
      setPending(false);
      if (!reply.ok) setFailure({ step, message: reply.failure.message });
      return reply.ok;
    },
  };
}

/** The service that reads aloud and its key, consent, model and voice, as rows. */
export function CloudVoice({
  source,
  cloud,
  service,
  machine,
  connection,
}: {
  source: ReadAloudSource;
  cloud: ReadAloudCloud;
  service: ServiceState;
  /** The connection's name, as used in a sentence. */
  machine: string;
  connection: string | undefined;
}) {
  return (
    <>
      <SettingsRow
        name="Service"
        control={(id) => (
          <Select<ReadAloudService>
            aria-labelledby={id}
            className="max-w-60"
            items={cloud.services.map((item) => ({ value: item.id, label: serviceLabel(item.id) }))}
            value={service.id}
            onValueChange={(chosen) => chooseVoice({ service: chosen })}
          />
        )}
      />
      <ServiceRows
        key={service.id}
        source={source}
        address={service.id === "custom" ? cloud.customAddress : undefined}
        service={service}
        machine={machine}
        connection={connection}
      />
    </>
  );
}

function ServiceRows({
  source,
  address,
  service,
  machine,
  connection,
}: {
  source: ReadAloudSource;
  /** The address of the person's own service, null until typed. Missing for the others. */
  address: string | null | undefined;
  service: ServiceState;
  machine: string;
  connection: string | undefined;
}) {
  const { pending, failureOf, clear, run } = useSteps();
  const [asking, setAsking] = useState<{
    kind: "key" | "remove" | "consent";
    opener: HTMLElement | null;
  }>();
  const dictationHasKey = useDictationHasKey(connection, service.id);
  const name = serviceNames[service.id];

  function ask(kind: "key" | "remove" | "consent", opener: HTMLElement | null) {
    clear();
    setAsking({ kind, opener });
  }
  async function addKey(action: () => Promise<Outcome<void>>, opener: HTMLElement | null) {
    const saved = await run("key", action);
    if (saved && !service.keySet && !service.consented && address !== null) ask("consent", opener);
  }
  function submit(key?: string) {
    if (!asking) return;
    const { kind, opener } = asking;
    setAsking(undefined);
    if (kind === "key" && key)
      void addKey(() => source.setKey({ service: service.id, key }), opener);
    if (kind === "remove") void run("key", () => source.removeKey({ service: service.id }));
    if (kind === "consent")
      void run("consent", () =>
        source.consent({ service: service.id, given: true, ...(address && { address }) }),
      );
  }

  return (
    <>
      {address !== undefined && (
        <TextRow
          name="Address"
          description="Without /audio/speech at the end. It starts with https, or with http for a service on the same computer."
          value={address}
          check={(text) =>
            customAddressSchema.safeParse(text).success
              ? null
              : "Enter an address of up to 2,048 characters."
          }
          failure={failureOf("address")}
          onSave={(customAddress) => void run("address", () => source.configure({ customAddress }))}
        />
      )}
      <KeyRow
        name={serviceLabel(service.id)}
        machine={machine}
        keySet={service.keySet}
        pending={pending}
        failure={failureOf("key")}
        offered={
          dictationHasKey
            ? {
                label: "Use dictation's key",
                line: `No key yet. Dictation has one for ${name}.`,
                use: (opener) =>
                  void addKey(() => source.useDictationKey({ service: service.id }), opener),
              }
            : undefined
        }
        onAdd={(opener) => ask("key", opener)}
        onRemove={(opener) => ask("remove", opener)}
      />
      <ConsentRow
        consented={service.consented}
        ready={address !== null}
        pending={pending}
        failure={failureOf("consent")}
        onAllow={(opener) => ask("consent", opener)}
        onWithdraw={() =>
          void run("consent", () => source.consent({ service: service.id, given: false }))
        }
      />
      {service.keySet && service.consented && (
        <VoiceRows key={address ?? service.id} source={source} service={service} />
      )}
      {asking && (
        <CloudDialog
          kind={asking.kind}
          name={name}
          question={`Send answers to ${name}?`}
          machine={machine}
          keySet={service.keySet}
          close={() => setAsking(undefined)}
          submit={submit}
          opener={asking.opener}
        >
          <p>
            When you have something read aloud with {name}, {machine} sends the text of the answer
            to {name}, with the key saved on {machine}. {name}'s own terms apply to what it
            receives, and it may charge you for it. No text is sent until you have something read,
            play a sample or hold a voice conversation.
          </p>
          {address && (
            <>
              <p className="font-code whitespace-pre-wrap wrap-anywhere">{address}</p>
              {service.keySet && <p>The saved Custom key will be sent to this address.</p>}
            </>
          )}
        </CloudDialog>
      )}
    </>
  );
}

type Listed<Item> = { items: readonly Item[] | null; failure: string | null; again: () => void };

/** Reads a list of the service, again when `of` changes. */
function useList<Item>(of: string, read: () => Promise<Outcome<readonly Item[]>>): Listed<Item> {
  const [attempt, setAttempt] = useState(0);
  const [got, setGot] = useState<{ of: string; reply: Outcome<readonly Item[]> } | null>(null);
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    let wanted = true;
    void latest.current().then((reply) => {
      if (wanted) setGot({ of, reply });
    });
    return () => {
      wanted = false;
    };
  }, [of, attempt]);
  const reply = got?.of === of ? got.reply : null;
  return {
    items: reply?.ok ? reply.value : null,
    failure: reply && !reply.ok ? reply.failure.message : null,
    again: () => {
      setGot(null);
      setAttempt((count) => count + 1);
    },
  };
}

function VoiceRows({ source, service }: { source: ReadAloudSource; service: ServiceState }) {
  const { id } = service;
  const names = voiceSettings[id];
  const chosen = useCloudVoice(service);
  const models = useList(id, async () => {
    if (!service.hasModels) return { ok: true, value: [] };
    const reply = await source.cloudModels({ service: id });
    return reply.ok ? { ...reply, value: reply.value.models } : reply;
  });
  const readVoices = async (model: string | null) => {
    if (service.hasModels && model === null) return { ok: true as const, value: [] };
    const reply = await source.cloudVoices({ service: id, model });
    return reply.ok ? { ...reply, value: reply.value.voices } : reply;
  };
  const voices = useList(`${id} ${chosen.model}`, () => readVoices(chosen.model));

  async function chooseModel(model: string) {
    if (!names.model || model === chosen.model) return;
    writeSavedSetting(names.model, model);
    writeSavedSetting(names.voice, null);
    const reply = await readVoices(model);
    const first = reply.ok ? reply.value[0] : undefined;
    const untouched =
      readSavedSetting(names.model) === model && readSavedSetting(names.voice) === null;
    if (first && untouched && model !== service.model) writeSavedSetting(names.voice, first.id);
  }

  return (
    <>
      {service.hasModels && (
        <ListedRow
          name="Model"
          list={models}
          value={chosen.model}
          check={(text) =>
            cloudModelSchema.safeParse(text).success
              ? null
              : "Use up to 200 letters, digits or . _ / : -"
          }
          onChoose={(model) => void chooseModel(model)}
        />
      )}
      <ListedRow
        name="Voice"
        list={voices}
        value={chosen.voice}
        check={(text) =>
          cloudVoiceIdSchema.safeParse(text).success ? null : "Use 1 to 200 characters."
        }
        onChoose={(voice) => writeSavedSetting(names.voice, voice)}
      />
    </>
  );
}

/** Chooses from a list of the service, or takes a name typed where it has none. */
function ListedRow({
  name,
  list,
  value,
  check,
  onChoose,
}: {
  name: string;
  list: Listed<{ id: string; name: string; note?: string | undefined }>;
  value: string | null;
  check: (text: string) => string | null;
  onChoose: (id: string) => void;
}) {
  const { items, failure, again } = list;
  if (failure || items?.length === 0)
    return (
      <TextRow
        name={name}
        description={failure && "The list could not be read. You can type the name."}
        value={value}
        check={check}
        failure={failure}
        onSave={onChoose}
        again={failure ? again : undefined}
      />
    );
  const missing = value !== null && items?.every((item) => item.id !== value);
  return (
    <SettingsRow
      name={name}
      control={(id) => (
        <Select
          aria-labelledby={id}
          className="w-64"
          items={[
            ...(items ?? []).map((item) => ({
              value: item.id,
              label: item.name,
              ...(item.note && { note: item.note }),
            })),
            ...(missing ? [{ value, label: value }] : []),
          ]}
          value={value}
          placeholder={items ? "Choose…" : "Reading the list…"}
          disabled={!items}
          onValueChange={onChoose}
        />
      )}
    />
  );
}

function TextRow({
  name,
  description,
  value,
  check,
  failure,
  onSave,
  again,
}: {
  name: string;
  description?: string | null;
  value: string | null;
  /** Gives what is wrong with a text, if anything. */
  check: (text: string) => string | null;
  failure: string | null;
  onSave: (text: string) => void;
  again?: (() => void) | undefined;
}) {
  const [text, setText] = useState<string | null>(null);
  const wrong = text ? check(text) : null;
  return (
    <SettingsRow
      name={name}
      description={description && <span className="block whitespace-normal">{description}</span>}
      failure={wrong ?? failure}
      control={(id) => (
        <div className="flex gap-2">
          <Input
            aria-labelledby={id}
            aria-invalid={wrong !== null}
            className="w-56"
            value={text ?? value ?? ""}
            onValueChange={setText}
            onBlur={() => {
              if (text === null || wrong) return;
              if (text && text !== value) onSave(text);
              setText(null);
            }}
          />
          {again && <Button onClick={again}>Try again</Button>}
        </div>
      )}
    />
  );
}
