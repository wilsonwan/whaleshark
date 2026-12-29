import {
  missionColors,
  missionIconOf,
  missionLimits,
  searchMissionIcons,
  storedMissionIcon,
} from "@whaleshark/protocol";
import { Ban, Search } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { Button } from "../ui/Button";
import { cx, disabledLook } from "../ui/classes";
import { Input } from "../ui/Input";
import { Tooltip } from "../ui/Tooltip";
import { MissionIcon } from "./Icon";
import { colourOf, inkOf } from "./looks";
import { Failure } from "./rows";

export interface Look {
  icon: string;
  color: string;
}

interface Choice {
  icon: string;
  name: string;
}

const inRow = 8;
const noPicture: Choice = { icon: "", name: "The picture of all projects" };
const all: readonly Choice[] = toChoices("");

function toChoices(query: string): Choice[] {
  return searchMissionIcons(query).map((entry) => ({
    icon: storedMissionIcon(entry),
    name: entry.label,
  }));
}

const emojiChoice = (icon: string): Choice => ({ icon, name: `${icon}, your own emoji` });

/** The emoji that a text consists of, as the person's own. Undefined for every other text. */
function ownEmoji(text: string) {
  const typed = text.trim().replace(/\uFE0E$/u, "");
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(typed)) return undefined;
  if (Array.from(typed).length > missionLimits.icon) return undefined;
  const parts = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(typed);
  return [...parts].length === 1 ? typed : undefined;
}

const isOwn = (icon: string) => icon !== "" && !missionIconOf(icon);

/** The icon and the colour of a project, with a search. The place that shows it says what a choice does. */
export function IconPicker({
  icon,
  color,
  hasColours,
  disabled = false,
  failure = "",
  onChoose,
}: Look & {
  hasColours: boolean;
  disabled?: boolean;
  failure?: string;
  onChoose: (change: Partial<Look>) => void;
}) {
  const [query, setQuery] = useState("");
  const [before] = useState(icon);
  const [stop, setStop] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const own = [icon, before].find(isOwn);
  const typed = ownEmoji(query);
  const choices = typed
    ? [emojiChoice(typed)]
    : query.trim()
      ? toChoices(query)
      : [noPicture, ...(own ? [emojiChoice(own)] : []), ...all];
  const stopAt = [stop, icon].find((one) => choices.some((choice) => choice.icon === one));
  const first = stopAt ?? choices[0]?.icon;
  const current = colourOf(color);
  const shownColour = hasColours ? color : "";

  const buttons = () => [...(grid.current?.querySelectorAll<HTMLElement>("button") ?? [])];

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const now = buttons();
      (now.find((button) => button.tabIndex === 0) ?? now[0])?.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (query.trim() && choices[0]) onChoose({ icon: choices[0].icon });
    }
  }

  function onGridKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const now = buttons();
    const at = now.indexOf(event.target as HTMLElement);
    const to = {
      ArrowRight: at + 1,
      ArrowLeft: at - 1,
      ArrowDown: at + inRow,
      ArrowUp: at - inRow,
      Home: 0,
      End: now.length - 1,
    }[event.key];
    if (to === undefined || at === -1) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && to < 0) search.current?.focus();
    else now[to]?.focus();
  }

  return (
    <div className="flex w-65 max-w-full flex-col gap-2.5">
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted"
        />
        <Input
          ref={search}
          aria-label="Search icons"
          placeholder="Search, or type an emoji"
          autoComplete="off"
          spellCheck={false}
          className="pl-8"
          disabled={disabled}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKey}
        />
      </div>
      <div
        ref={grid}
        role="group"
        aria-label="Icons"
        className="-mx-0.5 grid max-h-54 grid-cols-8 overflow-y-auto overscroll-contain px-0.5 py-0.5 empty:hidden"
        onKeyDown={onGridKey}
      >
        {choices.map((choice) => (
          <Tooltip key={choice.icon} content={choice.name}>
            <button
              type="button"
              aria-label={choice.name}
              aria-pressed={choice.icon === icon}
              tabIndex={choice.icon === first ? 0 : -1}
              disabled={disabled}
              onFocus={() => setStop(choice.icon)}
              onClick={() => onChoose({ icon: choice.icon })}
              className={cx(
                "flex aspect-square items-center justify-center rounded-row hover:bg-hover",
                choice.icon === icon && "bg-chosen ring-2 ring-line-strong ring-inset",
                disabledLook,
              )}
            >
              <MissionIcon icon={choice.icon} color={shownColour} className="size-4.5!" />
            </button>
          </Tooltip>
        ))}
      </div>
      <p role="status" className="px-0.5 text-small text-muted empty:hidden">
        {choices.length ? null : "No icon has that name. An emoji works too."}
      </p>
      {hasColours && (
        <div role="group" aria-label="Colour" className="flex justify-between">
          {([undefined, ...missionColors] as const).map((colour) => {
            const name = colour ? colour[0]!.toUpperCase() + colour.slice(1) : "None";
            return (
              <Tooltip key={name} content={name}>
                <button
                  type="button"
                  aria-label={name}
                  aria-pressed={current === colour}
                  disabled={disabled}
                  onClick={() => onChoose({ color: colour ?? "" })}
                  className={cx(
                    "flex size-6 items-center justify-center rounded-full",
                    current === colour && "ring-2 ring-line-strong ring-inset",
                    disabledLook,
                  )}
                >
                  {colour ? (
                    <span
                      className="size-3.5 rounded-full"
                      style={{ backgroundColor: inkOf(colour) }}
                    />
                  ) : (
                    <Ban aria-hidden className="size-3.5 text-muted" />
                  )}
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}
      <Button
        variant="quiet"
        size="small"
        className="self-end"
        disabled={disabled || (icon === "" && shownColour === "")}
        focusableWhenDisabled
        onClick={() => onChoose({ icon: "", ...(hasColours && { color: "" }) })}
      >
        Reset
      </Button>
      <Failure>{failure}</Failure>
    </div>
  );
}
