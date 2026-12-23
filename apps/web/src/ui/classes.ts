/** Joins class names, skipping empty ones. */
export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

export const disabledLook =
  "disabled:cursor-default disabled:opacity-45 data-disabled:cursor-default data-disabled:opacity-45";

/** A place to type in. It has no size, so it fits one line and many. */
export const fieldLook =
  "rounded-row bg-control text-primary transition-colors placeholder:text-subtle hover:bg-control-hover focus:bg-control";

export const radioLook =
  "flex size-4 shrink-0 items-center justify-center rounded-full border border-line-strong bg-control transition-colors data-checked:border-accent";

export const radioDotLook = "size-2 rounded-full bg-accent data-unchecked:hidden";

export const controlLabel =
  "inline-flex min-w-0 items-center gap-2 text-ui select-none has-data-disabled:cursor-default has-data-disabled:opacity-45";

export const inlineIcon = "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";

/** Marks what the sidebar has open: a session or a page. */
export const openInSidebar = "bg-chosen shadow-[0_1px_5px_rgb(0_0_0/0.08)]";
