import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { DictationModel } from "@whaleshark/protocol";
import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactElement, type ReactNode } from "react";
import {
  accuracy,
  downloadPercent,
  formatSize,
  type MachineDictation,
  modelWords,
  orderModels,
  speedOn,
  speedShown,
  steps,
  type ModelOrder,
  type SpeedOn,
} from "../dictation";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx, radioDotLook, radioLook } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Progress } from "../ui/Progress";
import { SegmentedControl } from "../ui/SegmentedControl";
import { getModelSetting, settingNameMark } from "./reveal";
import { SettingsGroup } from "./SettingsGroup";

const publisher = "https://huggingface.co/handy-computer";
const orders: { value: ModelOrder; label: string }[] = [
  { value: "suggested", label: "Suggested" },
  { value: "accuracy", label: "Accuracy" },
  { value: "speed", label: "Speed" },
];
const columns = cx(
  "grid grid-cols-[minmax(0,1fr)_6.5rem_6.5rem_9rem] items-center gap-x-4 px-3.5",
  "@max-[34rem]:flex @max-[34rem]:flex-wrap @max-[34rem]:gap-y-1.5",
);
const processor: Record<SpeedOn, string> = { gpu: "GPU", cpu: "CPU" };

/** The models of one computer, to choose from, get and delete. */
export function ModelList({
  title,
  state,
  isPending,
  failureOf,
  onChoose,
  onAction,
  buttonRef,
}: {
  title: string;
  state: MachineDictation;
  isPending: (model: string) => boolean;
  failureOf: (model: string) => string | null;
  onChoose: (model: string) => void;
  onAction: (model: DictationModel) => void;
  buttonRef: (model: string, button: HTMLButtonElement | null) => void;
}) {
  const [order, setOrder] = useState<ModelOrder>("suggested");
  const on = speedOn(state);
  const words = modelWords(state.models, on);
  const measured = state.models.some((model) => model.measured);
  const downloading = state.models.find((model) => model.download.state === "downloading");
  return (
    <div className="@container flex flex-col gap-2">
      <SettingsGroup
        title={title}
        actions={
          measured && (
            <SegmentedControl
              aria-label="Sort the models by"
              options={orders}
              value={order}
              onValueChange={setOrder}
            />
          )
        }
      >
        {measured && (
          <div
            aria-hidden
            className={cx(columns, "pt-1.5 text-small text-muted @max-[34rem]:hidden!")}
          >
            <span />
            <span>Accuracy</span>
            <span>Speed</span>
          </div>
        )}
        <RadioGroup
          aria-label="Model"
          value={state.model}
          onValueChange={(model) => {
            if (typeof model === "string") onChoose(model);
          }}
        >
          {orderModels(state.models, order, on).map((model) => (
            <ModelRow
              key={model.id}
              model={model}
              word={words.get(model.id)}
              on={on}
              isDefault={model.id === state.models[0]?.id}
              chosen={model.id === state.model}
              otherDownload={downloading && downloading.id !== model.id ? downloading : undefined}
              dictating={state.dictating}
              pending={isPending(model.id)}
              failure={failureOf(model.id)}
              buttonRef={(button) => buttonRef(model.id, button)}
              onAction={() => onAction(model)}
            />
          ))}
        </RadioGroup>
      </SettingsGroup>
      {measured && (
        <p className="text-small text-muted">
          Measured by{" "}
          <a
            href={publisher}
            target="_blank"
            rel="noreferrer"
            className="text-accent underline underline-offset-2"
          >
            handy-computer
          </a>
          , the publisher of these files: English words of the FLEURS test set, and speech on the{" "}
          {processor[on]} of a laptop (Ryzen 4750U). Your computer may be faster or slower.
        </p>
      )}
    </div>
  );
}

function Steps({ name, value }: { name: string; value: { steps: number; text: string } }) {
  return (
    <span className="flex flex-col gap-1 @max-[34rem]:pl-6.5">
      <span aria-hidden className="flex gap-0.5">
        {Array.from({ length: steps }, (_, index) => (
          <span
            key={index}
            data-step={index < value.steps ? "on" : "off"}
            className={cx(
              "h-1 flex-1 rounded-full",
              index < value.steps ? "bg-muted" : "bg-line-strong",
            )}
          />
        ))}
      </span>
      <span className="text-small whitespace-nowrap">
        <span className="sr-only @max-[34rem]:not-sr-only">{name}: </span>
        {value.text}
      </span>
    </span>
  );
}

function DownloadState({ model }: { model: DictationModel }) {
  const { download, name } = model;
  if (download.state === "failed")
    return <span className="text-small text-error wrap-anywhere">{download.message}</span>;
  if (download.state !== "downloading") return null;
  const percent = downloadPercent(download.received, download.total);
  const of = formatSize(download.total > 0 ? download.total : model.bytes);
  return (
    <span className="flex max-w-60 flex-col gap-1">
      <span className="text-small text-muted">{`Downloading ${percent}% of ${of}`}</span>
      <Progress aria-label={`Download of ${name}`} value={percent} />
    </span>
  );
}

const actionText = {
  absent: (name: string) => ({ text: "Download", label: `Download ${name}` }),
  downloading: (name: string) => ({ text: "Cancel", label: `Cancel download of ${name}` }),
  ready: (name: string) => ({ text: "Delete", label: `Delete ${name}` }),
  failed: (name: string) => ({ text: "Try again", label: `Try again to download ${name}` }),
} as const;

function ModelRow({
  model,
  word,
  on,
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
  word: string | undefined;
  on: SpeedOn;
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
  const factsId = useId();
  const detailsId = useId();
  const [open, setOpen] = useState(false);
  const { measured } = model;
  const { state } = model.download;
  const { text, label } = actionText[state](model.name);
  const startsDownload = state === "absent" || state === "failed";
  const blockedBy =
    startsDownload && otherDownload
      ? `Wait for ${otherDownload.name} to finish downloading`
      : state === "ready" && dictating
        ? "Wait for the dictation to end"
        : null;
  const facts = [model.languages, formatSize(model.bytes), state === "ready" && "Downloaded"];
  return (
    <div role="group" aria-labelledby={nameId} className="flex flex-col py-2">
      <div className={columns}>
        <div className="flex min-w-0 items-start gap-2.5 @max-[34rem]:basis-full">
          <Radio.Root
            value={model.id}
            aria-labelledby={nameId}
            aria-describedby={factsId}
            className={cx(radioLook, "mt-0.5")}
          >
            <Radio.Indicator className={radioDotLook} />
          </Radio.Root>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span id={nameId} className="text-ui font-medium wrap-anywhere">
                {model.name}
              </span>
              {word && <Badge variant="accent">{word}</Badge>}
            </span>
            <span id={factsId} className="text-small text-muted">
              {facts.filter(Boolean).join(" · ")}
            </span>
            <DownloadState model={model} />
            <span role="alert" className="text-small text-error wrap-anywhere empty:hidden">
              {failure}
            </span>
          </span>
        </div>
        {measured ? <Steps name="Accuracy" value={accuracy(measured)} /> : <span />}
        {measured ? <Steps name="Speed" value={speedShown(measured, on)} /> : <span />}
        <div
          className="ml-auto flex items-center justify-end gap-1"
          {...(chosen && startsDownload && { [settingNameMark]: getModelSetting })}
        >
          <WhyDisabled reason={blockedBy}>
            <Button
              size="small"
              ref={buttonRef}
              aria-label={label}
              disabled={blockedBy !== null || pending}
              focusableWhenDisabled
              onClick={onAction}
            >
              {text}
            </Button>
          </WhyDisabled>
          <IconButton
            label={`More about ${model.name}`}
            icon={<ChevronDown className={cx("transition-transform", open && "rotate-180")} />}
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
          />
        </div>
      </div>
      <dl
        id={detailsId}
        hidden={!open}
        className={cx(
          "mt-1.5 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 pr-3.5 pl-11 text-small",
          open && "grid",
        )}
      >
        <Fact name="Word list">
          {model.wordList ? "Spells the words of your list right" : "Does not use it"}
        </Fact>
        <Fact name="Live text">
          {model.liveText ? "Shows words as you speak" : "Shows text at each pause"}
        </Fact>
        <Fact name="Licence">{model.licence}</Fact>
        {isDefault && <Fact name="Default">Used until you choose another</Fact>}
      </dl>
    </div>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{name}</dt>
      <dd>{children}</dd>
    </>
  );
}

function WhyDisabled({ reason, children }: { reason: string | null; children: ReactElement }) {
  return (
    <BaseTooltip.Root disabled={reason === null}>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side="bottom" sideOffset={6} className="z-50">
          <BaseTooltip.Popup className="floating-layer max-w-80 rounded-card px-2 py-1 text-small">
            {reason}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
