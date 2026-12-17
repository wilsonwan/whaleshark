/** Joins class names, skipping empty ones. */
export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

export const disabledLook =
  "disabled:cursor-default disabled:opacity-45 data-disabled:cursor-default data-disabled:opacity-45";

export const controlLabel =
  "inline-flex min-w-0 items-center gap-2 text-ui select-none has-data-disabled:cursor-default has-data-disabled:opacity-45";

export const inlineIcon = "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";
