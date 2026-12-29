import { Search, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";

/** A button that becomes a field, at first for the names of projects. */
export function ProjectSearch({
  label = "Search projects",
  className = "w-[min(--spacing(96.25),100cqw-(--spacing(52)))] @2xl:w-[min(--spacing(96.25),100cqw-(--spacing(88)))]",
  text,
  onChange,
  isOpen,
  setOpen,
}: {
  label?: string;
  /** How wide the field is. */
  className?: string;
  text: string;
  onChange: (text: string) => void;
  isOpen: boolean;
  setOpen: (open: boolean) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [isReturning, setReturning] = useState(false);
  useLayoutEffect(() => {
    if (isOpen) field.current?.focus();
  }, [isOpen]);
  useLayoutEffect(() => {
    if (!isReturning || isOpen) return;
    button.current?.focus();
    setReturning(false);
  }, [isReturning, isOpen]);
  if (!isOpen)
    return (
      <IconButton ref={button} label={label} icon={<Search />} onClick={() => setOpen(true)} />
    );
  return (
    <div
      className={cx("relative", className)}
      onBlur={(event) => {
        if (!text && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-subtle"
      />
      <Input
        ref={field}
        type="search"
        className={cx("px-8.5", "[&::-webkit-search-cancel-button]:hidden")}
        aria-label={label}
        placeholder={label}
        value={text}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          if (text) return onChange("");
          setReturning(true);
          setOpen(false);
        }}
      />
      {text && (
        <IconButton
          label="Clear the search"
          icon={<X />}
          className="absolute! top-1/2 right-1 -translate-y-1/2 [--icon-button-icon:0.875rem] [--icon-button-size:1.75rem]"
          onClick={() => {
            onChange("");
            field.current?.focus();
          }}
        />
      )}
    </div>
  );
}
