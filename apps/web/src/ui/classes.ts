/** Joins class names, skipping empty ones. */
export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

export const disabledLook =
  "disabled:cursor-not-allowed disabled:opacity-45 data-disabled:cursor-not-allowed data-disabled:opacity-45";

export const controlLabel =
  "inline-flex min-w-0 items-center gap-2 text-ui select-none has-data-disabled:cursor-not-allowed has-data-disabled:opacity-45";

export const inlineIcon = "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";
