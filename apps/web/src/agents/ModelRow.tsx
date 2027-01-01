import { Ellipsis, GripVertical, Star } from "lucide-react";
import { memo, useState } from "react";
import { useSource, type Model } from "../sessions";
import { useEditingComputer } from "../settings";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";
import { ModelNotes } from "../ui/ModelNotes";
import { Switch } from "../ui/Switch";

export type ModelAction =
  | { kind: "star" | "stop-renaming" }
  | { kind: "show"; show: boolean }
  | { kind: "menu"; button: HTMLElement }
  | { kind: "rename"; name: string };

export const modelMark = "data-model";

const iconButton =
  "flex size-7 shrink-0 items-center justify-center rounded-row text-muted hover:bg-hover disabled:opacity-50";

/** One model of an agent. It draws again only when what it is given changes, as lists can be long. */
export const ModelRow = memo(function ModelRow({
  model,
  shown,
  starred,
  locked,
  movable,
  dragged,
  renaming,
  problem,
  menuOpen,
  act,
}: {
  model: Model;
  shown: boolean;
  starred: boolean;
  locked: boolean;
  movable: boolean;
  dragged: boolean;
  renaming: boolean;
  /** Why it cannot be used now. */
  problem: string | null;
  menuOpen: boolean;
  act: (model: Model, action: ModelAction) => void;
}) {
  const { id, name } = model;
  const source = useSource();
  const [changed, setChanged] = useState(false);
  if (!renaming && changed) setChanged(false);
  useEditingComputer(renaming && changed ? source : null);
  return (
    <li
      {...{ [modelMark]: id }}
      draggable={movable && !renaming}
      className={cx(
        "group/model relative flex min-h-12 items-center gap-2 rounded-row px-3.5 py-1",
        dragged && "opacity-50",
      )}
    >
      {movable && (
        <GripVertical
          aria-hidden
          className="absolute left-0 size-3.5 cursor-grab text-subtle opacity-0 group-hover/model:opacity-100"
        />
      )}
      <button
        type="button"
        className={cx(iconButton, "-ml-1.5")}
        aria-label={`Favorite ${name}`}
        aria-pressed={starred}
        onClick={() => act(model, { kind: "star" })}
      >
        <Star
          className={cx("size-4", starred ? "fill-current text-highlight-icon" : "text-subtle")}
        />
      </button>
      {renaming ? (
        <form
          className="flex min-w-0 flex-1 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const typed = new FormData(event.currentTarget).get("name");
            act(model, { kind: "rename", name: typeof typed === "string" ? typed : "" });
          }}
        >
          <Input
            name="name"
            disabled={locked}
            aria-label={`Name of ${id}`}
            defaultValue={name === id ? "" : name}
            onChange={(event) => setChanged(event.target.value !== event.target.defaultValue)}
            placeholder={id}
            autoFocus
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              act(model, { kind: "stop-renaming" });
            }}
          />
          <Button type="submit" disabled={locked}>
            Save
          </Button>
        </form>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className={cx("min-w-0 truncate", (!shown || problem) && "text-muted")}>
              {name}
            </span>
            {model.isDefault && <Badge variant="accent">Default</Badge>}
            {model.added && <Badge>Added</Badge>}
            {problem && <span className="shrink-0 text-meta text-muted">{problem}</span>}
          </span>
          <ModelNotes model={model} />
          <span className="truncate font-code text-meta text-muted" title={id}>
            {id}
          </span>
        </div>
      )}
      <button
        type="button"
        className={iconButton}
        aria-label={`Actions for ${name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        disabled={locked}
        onClick={(event) => act(model, { kind: "menu", button: event.currentTarget })}
      >
        <Ellipsis className="size-4" />
      </button>
      <Switch
        aria-label={`Show ${name} in the picker`}
        checked={shown}
        disabled={locked}
        onCheckedChange={(show) => act(model, { kind: "show", show })}
      />
    </li>
  );
});
