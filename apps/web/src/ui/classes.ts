/** Joins class names, skipping empty ones. */
export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

/** A disabled control looks dimmed and shows it takes no input, in both modes. */
export const disabledLook =
  "disabled:cursor-not-allowed disabled:opacity-45 data-disabled:cursor-not-allowed data-disabled:opacity-45";

/** A label around a control that dims with the control when it is disabled. */
export const controlLabel =
  "inline-flex min-w-0 items-center gap-2 text-ui select-none has-data-disabled:cursor-not-allowed has-data-disabled:opacity-45";

/** Icons inside text controls. */
export const inlineIcon = "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";
