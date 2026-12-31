import { Ellipsis, Plus, Trash2, TriangleAlert } from "lucide-react";
import type { Shortcut } from "../commands";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { KeyCaps } from "../ui/KeyHint";
import { Menu, MenuItem } from "../ui/Menu";
import { sharedKeys, type Taken } from "./key-questions";
import { SettingsRow } from "./SettingsGroup";

/** The button that records, which the keys go to. */
export const recordingMark = "data-record-shortcut";
export const keyButtonMark = "data-shortcut-of";

export const recordingButton = () => document.querySelector<HTMLElement>(`[${recordingMark}]`);

export interface RowActs {
  /** Records keys in place of the one at the index, or one more after the last. */
  record: (index: number) => void;
  stop: () => void;
  /** Stops recording because the focus went elsewhere, where it stays. */
  leave: () => void;
  remove: (keys: string) => void;
  reset: () => void;
  /** The answer to the question whose the keys are to be. */
  use: (how: "move" | "share") => void;
}

export function ShortcutRow({
  shortcut: { name, command },
  nameOf,
  recording,
  question,
  failure,
  canAdd,
  canReset,
  acts,
}: {
  shortcut: Shortcut;
  nameOf: (id: string) => string;
  /** The place among the keys that is recorded now. */
  recording: number | undefined;
  question: (Taken & { keys: string }) | undefined;
  failure: string | undefined;
  canAdd: boolean;
  canReset: boolean;
  acts: RowActs;
}) {
  const { id, shortcuts, normalShortcut } = command;
  const isNew = recording !== undefined && recording >= shortcuts.length;
  const places: (string | undefined)[] =
    isNew || !shortcuts.length ? [...shortcuts, undefined] : [...shortcuts];
  const shared = sharedKeys(command);
  function keyButton(keys: string | undefined, index: number) {
    const active = recording === index;
    const label =
      index === 0
        ? `Change shortcut for ${name}`
        : keys
          ? `Change shortcut ${index + 1} for ${name}`
          : `New shortcut for ${name}`;
    const toRemove = keys ? " Backspace to remove." : "";
    return (
      <Button
        key={index}
        size="small"
        variant="quiet"
        className="px-1"
        aria-label={label}
        aria-description={active ? `Press keys. Escape to cancel.${toRemove}` : (keys ?? "None")}
        {...{ [keyButtonMark]: id, [recordingMark]: active ? "" : undefined }}
        onBlur={() => {
          if (active) acts.leave();
        }}
        onClick={() => (active ? acts.stop() : acts.record(index))}
      >
        {active ? (
          <span className="text-appr-badge-fg">Press keys…</span>
        ) : keys ? (
          <KeyCaps keys={keys} />
        ) : (
          "None"
        )}
      </Button>
    );
  }

  const lines = shared.map(({ keys, other, first }) => (
    <p key={`${keys} ${other.id}`} className="flex items-start gap-1.5 text-appr-badge-fg">
      <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">
        {keys} is also used for {nameOf(other.id)}. Where both can run, {nameOf(first.id)} does.
      </span>
    </p>
  ));
  return (
    <SettingsRow
      name={name}
      description={
        recording === undefined
          ? undefined
          : isNew
            ? "Esc to cancel"
            : "Esc to cancel · Backspace to remove"
      }
      failure={failure}
      control={() => (
        <div className="flex min-w-0 items-center">
          <div className="flex min-w-0 flex-wrap items-center justify-end">
            {places.map(keyButton)}
            {canReset && (
              <Button
                size="small"
                variant="quiet"
                aria-label={`Reset shortcut for ${name}`}
                title={normalShortcut ? `Reset to ${normalShortcut}` : "Reset to none"}
                onClick={acts.reset}
              >
                Reset
              </Button>
            )}
          </div>
          {shortcuts.length ? (
            <Menu
              align="end"
              trigger={<IconButton label={`More for ${name}`} icon={<Ellipsis />} />}
              finalFocus={() => recordingButton() ?? true}
            >
              {canAdd && (
                <MenuItem icon={<Plus />} onClick={() => acts.record(shortcuts.length)}>
                  Add another shortcut
                </MenuItem>
              )}
              {shortcuts.map((keys) => (
                <MenuItem key={keys} icon={<Trash2 />} onClick={() => acts.remove(keys)}>
                  Remove {keys}
                </MenuItem>
              ))}
            </Menu>
          ) : (
            <span aria-hidden className="w-(--icon-button-size) shrink-0" />
          )}
        </div>
      )}
      below={
        question || lines.length
          ? () => (
              <div className="flex flex-col gap-1.5 text-small">
                {lines}
                {question && (
                  <KeyQuestion
                    question={question}
                    name={name}
                    nameOf={nameOf}
                    stop={acts.stop}
                    use={acts.use}
                  />
                )}
              </div>
            )
          : undefined
      }
    />
  );
}

export function KeyQuestion({
  question,
  name,
  nameOf,
  stop,
  use,
}: {
  question: Taken & { keys: string };
  name: string;
  nameOf: (id: string) => string;
  stop: RowActs["stop"];
  use: RowActs["use"];
}) {
  const takenFrom = [
    ...question.holders.map((holder) => nameOf(holder.id)),
    ...(question.control ? [question.control] : []),
  ];

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-appr-badge-fg">
        {takenFrom.length
          ? `Move ${question.keys} from ${takenFrom.join(" and ")} to ${name}?`
          : `Use ${question.keys}?`}
      </span>
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        <Button type="button" size="small" variant="quiet" onClick={stop}>
          Cancel
        </Button>
        {question.canShare && (
          <Button type="button" size="small" onClick={() => use("share")}>
            Use for both
          </Button>
        )}
        <Button type="button" size="small" onClick={() => use("move")}>
          Use {question.keys}
        </Button>
      </div>
    </div>
  );
}
