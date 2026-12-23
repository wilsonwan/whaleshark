import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronDown } from "lucide-react";
import { useId, type ComponentProps, type ReactNode } from "react";
import { cx } from "./classes";

export interface NeedsYouCardProps extends Omit<
  ComponentProps<"section">,
  "title" | "children" | "aria-labelledby"
> {
  icon: ReactNode;
  title: ReactNode;
  /** Shown after the title while the card is folded. */
  summary?: ReactNode;
  children: ReactNode;
  /** Buttons at the end, the one to press most last. */
  actions?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  /** Called when the card folds to its title or opens again. */
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

/** The buttons at the end of a card, the one to press most last. */
export function CardActions({ children }: { children: ReactNode }) {
  return (
    <div
      data-card-actions=""
      className="-m-1 flex max-h-40 shrink-0 flex-wrap justify-end gap-2 overflow-y-auto p-1"
    >
      {children}
    </div>
  );
}

/** Something that waits for the owner. Folded, it shows only its title, and its content stays. */
export function NeedsYouCard({
  icon,
  title,
  summary,
  children,
  actions,
  open,
  defaultOpen = true,
  onOpenChange,
  className,
  ...section
}: NeedsYouCardProps) {
  const titleId = useId();
  return (
    <Collapsible.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}
      render={<section {...section} aria-labelledby={titleId} />}
      className={cx(
        "flex min-w-0 flex-col rounded-card border border-appr-border bg-fill",
        className,
      )}
    >
      <h2 className="flex min-w-0">
        <Collapsible.Trigger className="group flex min-h-11 w-full min-w-0 cursor-default items-center gap-2.5 rounded-card px-4 py-2 text-left">
          <span className="flex shrink-0 text-appr-badge-fg [&_svg]:size-4 [&_svg]:stroke-[1.75]">
            {icon}
          </span>
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span
              id={titleId}
              className="min-w-0 truncate text-ui font-semibold group-data-panel-open:whitespace-normal group-data-panel-open:wrap-anywhere"
            >
              {title}
            </span>
            {summary ? (
              <span className="min-w-0 flex-1 truncate text-small text-muted group-data-panel-open:hidden">
                {summary}
              </span>
            ) : null}
          </span>
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 stroke-[1.75] text-muted transition-[rotate] group-data-panel-open:rotate-180"
          />
        </Collapsible.Trigger>
      </h2>
      <Collapsible.Panel
        keepMounted
        className="flex min-w-0 flex-col gap-3 px-4 pb-3.5 text-ui [&[hidden]]:hidden"
      >
        {children}
        {actions ? <CardActions>{actions}</CardActions> : null}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
