import { LoaderCircle } from "lucide-react";
import type { RefObject } from "react";
import { clearFailure, showFailure } from "../composer/failures";
import { useCapabilities } from "../new-session/agents";
import { useModelList, type ModelList } from "../new-session/models";
import { useSource, type Model } from "../sessions/data";
import type { Session } from "../sessions/model";
import { Button } from "../ui/Button";
import { cut } from "../ui/cut";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/Select";
import { useSelectAction } from "../ui/useSelectAction";
import {
  defaultChoice,
  descriptionLimit,
  findModel,
  keptLevel,
  levelItems,
  modelItems,
  toChoice,
} from "./choices";

const pickerWidth = "@container w-48 max-w-full min-w-0";

function Busy({ busy }: { busy: boolean }) {
  return busy ? <LoaderCircle aria-hidden data-spinner className="animate-spin" /> : null;
}

function FailedList({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2 border-t border-line p-2 text-small">
      <span className="min-w-0 text-error wrap-anywhere">
        <Revealed text={cut(message, descriptionLimit)} />
      </span>
      <Button onClick={onRetry}>Try again</Button>
    </div>
  );
}

/** The model picker: the agent's models in the listing, shown by the current id until it is there. */
export function ModelPicker({
  list,
  value,
  busy,
  disabled,
  wrapper,
  onChoose,
  onRetry,
}: {
  list: ModelList;
  value: string | null;
  busy: boolean;
  disabled: boolean;
  wrapper?: RefObject<HTMLDivElement | null>;
  onChoose: (model: string | null) => void;
  onRetry: () => void;
}) {
  const loading = list.status === "loading";
  return (
    <div ref={wrapper} className={pickerWidth}>
      <Select
        aria-label="Model"
        aria-busy={busy || loading || undefined}
        items={modelItems(list, value)}
        value={value ?? defaultChoice}
        onValueChange={(next) => onChoose(toChoice(next))}
        disabled={disabled || loading}
        icon={<Busy busy={busy} />}
        notice={
          list.status === "failed" ? (
            <FailedList message={list.message} onRetry={onRetry} />
          ) : undefined
        }
      />
    </div>
  );
}

/** The thinking picker: Default, and the model's levels. */
export function ThinkingPicker({
  model,
  value,
  busy,
  disabled,
  wrapper,
  onChoose,
}: {
  model: Model;
  value: string | null;
  busy: boolean;
  disabled: boolean;
  wrapper?: RefObject<HTMLDivElement | null>;
  onChoose: (level: string | null) => void;
}) {
  return (
    <div ref={wrapper} className="@container w-36 max-w-full min-w-0">
      <Select
        aria-label="Thinking"
        aria-busy={busy || undefined}
        items={levelItems(model, value)}
        value={value ?? defaultChoice}
        onValueChange={(next) => onChoose(toChoice(next))}
        disabled={disabled}
        icon={<Busy busy={busy} />}
      />
    </div>
  );
}

/** The open session's model and thinking pickers, when its agent offers models. */
export function SessionModelPickers({ session }: { session: Session }) {
  const source = useSource();
  const capabilities = useCapabilities(source, session.agent);
  const { list, reload } = useModelList(source, session.agent, capabilities.models);
  const modelAction = useSelectAction();
  const levelAction = useSelectAction();
  if (!capabilities.models) return null;

  const switching = modelAction.busy || levelAction.busy;
  const current = findModel(list, session.model);

  const switchTo = (action: typeof modelAction, model: string | null, level: string | null) => {
    clearFailure(session.id);
    void action
      .run(() => source.setModel(session.id, model, level))
      .then((outcome) => {
        if (!outcome.ok) showFailure(session.id, outcome.failure.message);
      });
  };

  return (
    <>
      <ModelPicker
        list={list}
        value={session.model}
        busy={switching}
        disabled={switching}
        wrapper={modelAction.wrapper}
        onChoose={(next) => {
          if (next === session.model) return;
          switchTo(modelAction, next, keptLevel(findModel(list, next), session.thinkingLevel));
        }}
        onRetry={reload}
      />
      {current && current.levels.length > 0 ? (
        <ThinkingPicker
          model={current}
          value={session.thinkingLevel}
          busy={switching}
          disabled={switching}
          wrapper={levelAction.wrapper}
          onChoose={(next) => {
            if (next !== session.thinkingLevel) switchTo(levelAction, session.model, next);
          }}
        />
      ) : null}
    </>
  );
}
