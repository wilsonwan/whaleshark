import { Autocomplete } from "@base-ui/react/autocomplete";
import { X } from "lucide-react";
import { useState } from "react";
import { cx, disabledLook, fieldLook, inlineIcon } from "./classes";
import { Revealed } from "./Revealed";

const popup =
  "floating-layer max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) rounded-card p-1 text-ui data-empty:hidden";

function Suggestions() {
  return (
    <Autocomplete.Portal>
      <Autocomplete.Positioner align="start" sideOffset={4} className="z-50 outline-none">
        <Autocomplete.Popup className={popup}>
          <Autocomplete.List className="max-h-63 overflow-y-auto overscroll-contain">
            {(item: string) => (
              <Autocomplete.Item
                key={item}
                value={item}
                title={item}
                className="flex h-8 items-center rounded-row px-2.5 outline-none data-highlighted:bg-hover"
              >
                <span className="min-w-0 truncate">
                  <Revealed text={item} />
                </span>
              </Autocomplete.Item>
            )}
          </Autocomplete.List>
        </Autocomplete.Popup>
      </Autocomplete.Positioner>
    </Autocomplete.Portal>
  );
}

export interface SuggestFieldProps {
  "aria-label": string;
  placeholder?: string;
  suggestions: readonly string[];
  value: string;
  onValueChange: (value: string) => void;
}

/** A field that takes any text and offers known values. */
export function SuggestField({
  suggestions,
  value,
  onValueChange,
  placeholder,
  ...props
}: SuggestFieldProps) {
  const { contains } = Autocomplete.useFilter();
  const [isOpen, setOpen] = useState(false);
  return (
    <Autocomplete.Root
      items={suggestions}
      filter={contains}
      open={isOpen && suggestions.some((item) => contains(item, value))}
      onOpenChange={setOpen}
      value={value}
      onValueChange={onValueChange}
      openOnInputClick
    >
      <Autocomplete.Input
        {...props}
        placeholder={placeholder}
        className={cx("h-8.5 w-full min-w-0 px-3 text-ui", fieldLook, disabledLook)}
      />
      <Suggestions />
    </Autocomplete.Root>
  );
}

export interface SuggestListProps {
  "aria-label": string;
  placeholder?: string;
  suggestions: readonly string[];
  values: readonly string[];
  onValuesChange: (values: string[]) => void;
  /** How many values it takes. */
  max: number;
}

/** A field that takes several texts and offers known values. Enter adds what was typed. */
export function SuggestList({
  suggestions,
  values,
  onValuesChange,
  max,
  placeholder,
  ...props
}: SuggestListProps) {
  const [text, setText] = useState("");
  const full = values.length >= max;
  function add(value: string) {
    const next = value.trim();
    setText("");
    if (next && !full && !values.includes(next)) onValuesChange([...values, next]);
  }
  return (
    <div
      className={cx("flex min-h-8.5 w-full min-w-0 flex-wrap items-center gap-1 p-1", fieldLook)}
    >
      {values.map((value) => (
        <span
          key={value}
          className={cx(
            "inline-flex h-6.5 max-w-full min-w-0 items-center gap-1 rounded-full bg-accent-soft pr-1 pl-2.5 text-small",
            inlineIcon,
          )}
        >
          <span className="min-w-0 truncate">
            <Revealed text={value} />
          </span>
          <button
            type="button"
            aria-label={`Remove ${value}`}
            className="rounded-full p-0.5 text-muted hover:text-primary [&_svg]:size-3"
            onClick={() => onValuesChange(values.filter((other) => other !== value))}
          >
            <X aria-hidden />
          </button>
        </span>
      ))}
      <Autocomplete.Root
        items={suggestions.filter((item) => !values.includes(item))}
        value={text}
        onValueChange={(next, { reason }) => (reason === "item-press" ? add(next) : setText(next))}
        disabled={full}
        openOnInputClick
      >
        <Autocomplete.Input
          {...props}
          placeholder={full ? `Up to ${max}` : placeholder}
          className={cx(
            "h-6.5 min-w-20 flex-1 bg-transparent px-2 text-ui outline-none",
            disabledLook,
          )}
          onBlur={() => add(text)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Backspace" && !text && values.length)
              onValuesChange(values.slice(0, -1));
            const highlighted = event.currentTarget.getAttribute("aria-activedescendant");
            if (event.key !== "Enter" || highlighted) return;
            event.preventDefault();
            add(text);
          }}
        />
        <Suggestions />
      </Autocomplete.Root>
    </div>
  );
}
