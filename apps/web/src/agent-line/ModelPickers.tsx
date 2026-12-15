import { LoaderCircle } from "lucide-react";
import type { RefObject } from "react";
import type { ModelList } from "../new-session/models";
import type { Model } from "../sessions/data";
import { Button } from "../ui/Button";
import { cut } from "../ui/cut";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/Select";
import {
  defaultChoice,
  defaultModel,
  descriptionLimit,
  levelItems,
  modelItems,
  toChoice,
} from "./choices";

const pickerWidth = "@container w-48 max-w-full min-w-0";

const busyIcon = (busy: boolean) =>
  busy ? <LoaderCircle aria-hidden data-spinner className="animate-spin" /> : null;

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
        value={value ?? defaultModel(list)?.id ?? defaultChoice}
        onValueChange={(next) => onChoose(toChoice(next))}
        disabled={disabled || loading}
        icon={busyIcon(busy)}
        notice={
          list.status === "failed" ? (
            <FailedList message={list.message} onRetry={onRetry} />
          ) : undefined
        }
      />
    </div>
  );
}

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
        value={value ?? model.defaultLevel ?? defaultChoice}
        onValueChange={(next) => onChoose(next === model.defaultLevel ? null : toChoice(next))}
        disabled={disabled}
        icon={busyIcon(busy)}
      />
    </div>
  );
}
