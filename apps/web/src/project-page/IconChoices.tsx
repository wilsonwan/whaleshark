import {
  folderMarkColors,
  folderSymbolGroups,
  letterIcon,
  maxFolderEmojiBytes,
  searchMissionIcons,
} from "@whaleshark/protocol";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { FolderIcon, folderInk } from "../projects";
import { type IconChoice, type Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";

const option =
  "grid place-items-center rounded-row hover:bg-hover aria-pressed:bg-accent-soft aria-pressed:ring-2 aria-pressed:ring-accent aria-pressed:ring-inset";

function vertical(buttons: HTMLButtonElement[], at: number, columns: number, by: number) {
  const rows: HTMLButtonElement[][] = [];
  let group: Element | null = null;
  for (const button of buttons) {
    const section = button.closest('[role="group"]');
    if (section !== group || !rows.length || rows.at(-1)!.length === columns) rows.push([]);
    rows.at(-1)!.push(button);
    group = section;
  }
  const row = rows.findIndex((line) => line.includes(buttons[at]));
  const column = rows[row].indexOf(buttons[at]);
  const next = rows[row + by];
  return next?.[column] ?? next?.at(-1);
}

function move(event: KeyboardEvent<HTMLDivElement>, columns: number) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
  ];
  const at = buttons.findIndex((button) => button === event.target);
  if (at < 0) return;
  let next: HTMLButtonElement | undefined;
  switch (event.key) {
    case "ArrowLeft":
      next = buttons[at - 1];
      break;
    case "ArrowRight":
      next = buttons[at + 1];
      break;
    case "ArrowUp":
      next = vertical(buttons, at, columns, -1);
      break;
    case "ArrowDown":
      next = vertical(buttons, at, columns, 1);
      break;
    case "Home":
      next = buttons[0];
      break;
    case "End":
      next = buttons.at(-1);
      break;
    default:
      return;
  }
  event.preventDefault();
  next?.focus();
}

export function Swatches({ color, choose }: { color: number; choose: (index: number) => void }) {
  return (
    <div
      role="group"
      aria-label="Colour"
      onKeyDown={(event) => move(event, 9)}
      className="grid grid-cols-9 justify-items-center gap-y-1 py-1"
    >
      {folderMarkColors.map(({ name }, index) => (
        <button
          key={name}
          aria-label={name}
          title={name}
          aria-pressed={index === color}
          tabIndex={index === color ? 0 : -1}
          type="button"
          onClick={() => choose(index)}
          className="grid size-8 place-items-center rounded-full hover:bg-hover aria-pressed:ring-2 aria-pressed:ring-primary aria-pressed:ring-inset"
        >
          <span className="size-5 rounded-full" style={{ backgroundColor: folderInk(index) }} />
        </button>
      ))}
    </div>
  );
}

export function Catalogue({
  emoji,
  color,
  value,
  choose,
}: {
  emoji: boolean;
  color: number;
  value: string;
  choose: (value: string) => void;
}) {
  const [query, setQuery] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const typed = query.trim().toLowerCase();
  const found = new Set(searchMissionIcons(query).map(({ icon }) => icon));
  const groups = folderSymbolGroups.map(({ label, entries }) => ({
    label,
    entries: entries.filter(({ name }) => found.has(name) || name.includes(typed)),
  }));
  const keyOf = (entry: { name: string; emoji: string }) => (emoji ? entry.emoji : entry.name);
  const keys = groups.flatMap(({ entries }) => entries.map(keyOf));
  const stop = keys.includes(value) ? value : keys[0];
  return (
    <>
      {!emoji && (
        <Input
          aria-label="Search symbols"
          placeholder="Search by name or keyword"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (grid.current) grid.current.scrollTop = 0;
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
            } else if (event.key === "Enter" && typed && keys[0]) {
              event.preventDefault();
              choose(keys[0]);
            }
          }}
        />
      )}
      <div
        ref={grid}
        role="group"
        aria-label={emoji ? "Emoji suggestions" : "Symbols"}
        className="min-h-24 flex-1 space-y-3 overflow-y-auto overscroll-contain p-1"
        onKeyDown={(event) => move(event, 8)}
      >
        {keys.length === 0 && (
          <p role="status" className="text-muted">
            No matching symbols. Try another name or keyword.
          </p>
        )}
        {groups.map(
          ({ label, entries }) =>
            entries.length > 0 && (
              <div key={label} role="group" aria-label={label}>
                <h3 className="mb-1 text-small font-medium text-muted">{label}</h3>
                <div className="grid grid-cols-8 gap-1">
                  {entries.map((entry) => {
                    const key = keyOf(entry);
                    const name = emoji ? `${entry.emoji} ${entry.label}` : entry.label;
                    return (
                      <button
                        type="button"
                        key={entry.name}
                        aria-label={name}
                        title={name}
                        aria-pressed={key === value}
                        tabIndex={key === stop ? 0 : -1}
                        className={cx(option, "h-10")}
                        onClick={() => choose(key)}
                      >
                        <FolderIcon
                          name={entry.label}
                          size={emoji ? "size-7" : "size-5"}
                          icon={
                            emoji
                              ? { kind: "emoji", value: entry.emoji }
                              : { kind: "symbol", name: entry.name, color }
                          }
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            ),
        )}
      </div>
    </>
  );
}

export function MarkField({
  emoji,
  value,
  change,
  valid,
}: {
  emoji: boolean;
  value: string;
  change: (text: string) => void;
  valid: boolean;
}) {
  const note = useId();
  const invalid = value !== "" && !valid;
  const tooLong = emoji && invalid && new TextEncoder().encode(value).length > maxFolderEmojiBytes;
  return (
    <div className="space-y-1">
      <Input
        aria-label={emoji ? "Emoji" : "Initials"}
        aria-describedby={note}
        aria-invalid={invalid}
        spellCheck={false}
        autoComplete="off"
        placeholder={emoji ? "Type or paste an emoji" : "Enter initials"}
        value={value}
        onChange={(event) => change(event.target.value)}
      />
      <p
        id={note}
        role={invalid ? "alert" : undefined}
        className={cx("text-small", invalid ? "text-error" : "text-muted")}
      >
        {tooLong
          ? `Choose a single emoji of at most ${maxFolderEmojiBytes} UTF-8 bytes.`
          : emoji
            ? "Choose or enter a single emoji."
            : "Enter one or two letters or decimal digits."}
      </p>
    </div>
  );
}

export function Pictures({
  folder,
  selected,
  listed,
  retry,
  choose,
}: {
  folder: string;
  selected: string | undefined;
  listed: Outcome<readonly IconChoice[]> | undefined;
  retry: () => void;
  choose: (path: string) => void;
}) {
  const icons = listed?.ok ? listed.value : [];
  const options = [...icons, { path: letterIcon, url: null }];
  const stop = options.some(({ path }) => path === selected) ? selected : options[0].path;
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-1">
      {!listed ? (
        <p role="status" className="text-muted">
          Looking for pictures in the folder…
        </p>
      ) : !listed.ok ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-error wrap-anywhere">
            {listed.failure.message}
          </p>
          <Button onClick={retry}>Try again</Button>
        </div>
      ) : icons.length === 0 ? (
        <p className="text-muted">
          There is no picture in the folder that can be used as its icon. Add a logo or an app icon
          to see it here.
        </p>
      ) : null}
      <div
        role="group"
        aria-label="Pictures"
        className="grid grid-cols-3 gap-3"
        onKeyDown={(event) => move(event, 3)}
      >
        {options.map(({ path, url }) => {
          const label = path === letterIcon ? "The first letter" : path;
          return (
            <div key={path} className="flex min-w-0 flex-col items-center gap-1">
              <button
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={selected === path}
                tabIndex={path === stop ? 0 : -1}
                className={cx(option, "size-16 shrink-0")}
                onClick={() => choose(path)}
              >
                <FolderIcon name={folder} icon={url} size="size-10" />
              </button>
              <bdi className="max-w-full text-center text-small text-muted wrap-anywhere">
                {label}
              </bdi>
            </div>
          );
        })}
      </div>
    </div>
  );
}
