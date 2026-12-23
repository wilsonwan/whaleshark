import { ChevronRight } from "lucide-react";
import { useId, useState, type ComponentProps } from "react";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";

export function useDisclosure(defaultOpen = false) {
  const [manual, setOpen] = useState<boolean>();
  const open = manual ?? defaultOpen;
  const keep = useKeepInPlace();
  const id = useId();

  return {
    open,
    trigger: {
      "aria-expanded": open,
      "aria-controls": id,
      onClick: () => keep(() => setOpen(!open)),
    },
    panel: {
      id,
      hidden: !open,
      "data-timeline-reveal": manual || undefined,
    },
  };
}

export function DisclosureButton({
  className,
  children,
  arrow = true,
  ...props
}: ComponentProps<"button"> & {
  "aria-expanded": boolean;
  /** Whether an arrow says that it opens. */
  arrow?: boolean;
}) {
  return (
    <button
      {...props}
      type="button"
      className={cx("text-left transition-colors hover:bg-hover active:bg-accent-soft", className)}
    >
      {arrow && (
        <ChevronRight
          aria-hidden
          className={cx(
            "size-3 shrink-0 transition-[rotate,color]",
            props["aria-expanded"] ? "rotate-90 text-primary" : "text-muted",
          )}
        />
      )}
      {children}
    </button>
  );
}
