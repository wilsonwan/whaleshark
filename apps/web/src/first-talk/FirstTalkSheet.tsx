import { cloudKeySchema, type CloudProvider, type DictationModel } from "@whaleshark/protocol";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  dictationMessage,
  downloadPercent,
  formatSize,
  onDictationDisabled,
  providerNames,
  type CloudSettings,
  DictationTerms,
  unavailableLines,
} from "../dictation";
import { inSentence } from "../machines";
import { closeFirstTalk, focusAfterClose, getOverlays, openSettings, useOverlays } from "../shell";
import { Button } from "../ui/Button";
import { cardLook, ChoiceCard, ChoiceCards } from "../ui/ChoiceCard";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Progress } from "../ui/Progress";
import { Select } from "../ui/SearchSelect";
import type { FirstTalk } from "./first-talk";
import { useFirstTalk, type Way } from "./use-first-talk";

/** What a first press on dictation or voice opens while something for it is missing. */
export function FirstTalkSheet() {
  const { firstTalk } = useOverlays();
  useLayoutEffect(
    () =>
      onDictationDisabled(() => {
        if (getOverlays().firstTalk?.kind === "dictation") closeFirstTalk();
      }),
    [],
  );
  return firstTalk && <Sheet talk={firstTalk} />;
}

const purposes = {
  dictation: "What you say becomes text in the message box.",
  conversation: "You talk, and the answers are read aloud.",
};

const facts = ({ bytes, languages }: DictationModel, recommended: boolean) =>
  [recommended && "Recommended", formatSize(bytes), languages].filter(Boolean).join(" · ");

function Sheet({ talk }: { talk: FirstTalk }) {
  const setup = useFirstTalk(talk, closeFirstTalk);
  const { model, voice, way, cloud, services, cloudFirst, progress, failure, lacks, provider } =
    setup;
  const machine = inSentence(talk.target.name);
  const key = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);
  const downloads = way === "model" || !!talk.voice;

  function go() {
    if (way === "model" || lacks !== "key") return void setup.get();
    const typed = key.current!.value.trim();
    const valid = cloudKeySchema.safeParse(typed).success;
    setInvalid(!valid);
    if (!valid) return key.current!.focus();
    void setup.get(typed);
  }

  const local = model && {
    name: model.name,
    detail: facts(model, setup.recommended),
  };
  const cards: Way[] = cloudFirst ? ["cloud", "model"] : ["model", "cloud"];
  return (
    <Dialog
      open
      title={talk.kind === "dictation" ? "Talk instead of typing" : "Talk with the agent"}
      finalFocus={focusAfterClose}
      onOpenChange={(open) => {
        if (!open) closeFirstTalk();
      }}
      footer={
        progress ? (
          <Button onClick={() => void setup.cancel()}>Cancel</Button>
        ) : (
          <Button
            variant="primary"
            focusableWhenDisabled
            disabled={setup.waiting || !setup.available}
            onClick={go}
          >
            {way === "cloud" && lacks
              ? "Allow and start"
              : downloads
                ? "Download and start"
                : "Start"}
          </Button>
        )
      }
    >
      <p>
        {purposes[talk.kind]}
        {way === "model" && ` It happens on ${machine}.`}
      </p>
      {!setup.available && <p role="alert">{unavailableLines["not-connected"]}</p>}
      {progress ? (
        <Downloading {...progress} />
      ) : (
        <>
          {talk.model &&
            (cloud ? (
              <ChoiceCards<Way>
                aria-label="What turns speech into text"
                value={way}
                onValueChange={setup.setWay}
                className="flex flex-col gap-2 pt-1"
              >
                {cards.map((card) =>
                  card === "model" ? (
                    <ChoiceCard
                      key={card}
                      value={card}
                      name={local?.name ?? "A speech model"}
                      detail={local?.detail ?? "Looking for the one that suits you…"}
                    />
                  ) : (
                    <ChoiceCard
                      key={card}
                      value={card}
                      name="A cloud service"
                      detail={
                        cloud.providers.some(({ keySet }) => keySet)
                          ? "No speech model to download"
                          : "No speech model to download. Needs a key."
                      }
                    />
                  ),
                )}
              </ChoiceCards>
            ) : (
              <Facts
                name={local?.name ?? "A speech model"}
                detail={local?.detail ?? "Looking for the one that suits you…"}
              />
            ))}
          {way === "cloud" && cloud && (
            <Service
              cloud={cloud}
              services={services}
              provider={provider}
              machine={machine}
              choose={setup.setProvider}
              needsKey={lacks === "key"}
              keyField={key}
              invalid={invalid}
              submit={go}
            />
          )}
          {talk.voice &&
            voice &&
            (talk.model ? (
              <p className="text-muted">
                The voice that reads the answers comes too: {formatSize(voice.bytes)}.
              </p>
            ) : (
              <Facts
                name="A voice that reads the answers"
                detail={`${voice.name} · ${formatSize(voice.bytes)}`}
              />
            ))}
          {talk.model && (
            <div className="flex justify-end pt-1">
              <Button size="small" onClick={() => openSettings("dictation")}>
                Choose another local speech model
              </Button>
            </div>
          )}
        </>
      )}
      {failure && (
        <p role="alert" className="text-error wrap-anywhere">
          {dictationMessage(failure)}
        </p>
      )}
    </Dialog>
  );
}

function Facts({ name, detail }: { name: string; detail: string }) {
  return (
    <div className={cardLook}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-ui font-medium wrap-anywhere">{name}</span>
        <span className="text-small text-muted wrap-anywhere">{detail}</span>
      </span>
    </div>
  );
}

function Downloading({ done, total }: { done: number; total: number }) {
  const percent = downloadPercent(done, total);
  return (
    <div className="flex flex-col gap-2 py-1">
      <p role="status">It starts by itself when the download is done.</p>
      <Progress aria-label="Download" value={percent} />
      <p className="text-small text-muted">
        {percent}% of {formatSize(total)}
      </p>
    </div>
  );
}

function Service({
  cloud,
  services,
  provider,
  machine,
  choose,
  needsKey,
  keyField,
  invalid,
  submit,
}: {
  cloud: CloudSettings;
  services: readonly CloudProvider[];
  provider: CloudProvider;
  machine: string;
  choose: (provider: CloudProvider) => void;
  needsKey: boolean;
  keyField: React.RefObject<HTMLInputElement | null>;
  invalid: boolean;
  submit: () => void;
}) {
  const id = useId();
  const entry = cloud.providers.find((item) => item.id === provider);
  return (
    <div className="flex flex-col gap-2 pt-1">
      <div className="flex items-center justify-between gap-3">
        <span id={id}>Service</span>
        <Select<CloudProvider>
          aria-labelledby={id}
          className="max-w-60"
          items={services.map((value) => ({ value, label: providerNames[value] }))}
          value={provider}
          onValueChange={choose}
        />
      </div>
      {needsKey && (
        <label className="flex flex-col gap-1">
          API key
          <Input
            key={provider}
            ref={keyField}
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={invalid}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              submit();
            }}
          />
        </label>
      )}
      {invalid && (
        <p role="alert" className="text-error">
          Use up to 1,024 plain characters without spaces.
        </p>
      )}
      {!entry?.consented && (
        <div className="flex flex-col gap-2 text-small text-muted">
          <DictationTerms
            provider={provider}
            address={provider === "custom" ? cloud.customAddress! : undefined}
            machine={machine}
            keySet={!!entry?.keySet}
          />
        </div>
      )}
    </div>
  );
}
