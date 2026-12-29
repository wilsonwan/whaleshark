import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronDown } from "lucide-react";
import { useId, type ComponentProps, type ReactNode } from "react";
import { cx } from "./classes";
import { Mark } from "./Mark";

export interface NeedsYouCardProps extends Omit<
  ComponentProps<"section">,
  "title" | "children" | "aria-labelledby"
> {
  icon: ReactNode;
  title: ReactNode;
  /** The words of a title that has a link in it. The card then needs `open`. */
  titleWords?: string | undefined;
  /** Shown after the title while the card is folded. */
  summary?: ReactNode;
  besideTitle?: ReactNode;
  children: ReactNode;
  /** Buttons at the end, the one to press most last. */
  actions?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  /** Called when the card folds to its title or opens again. */
  onOpenChange?: (open: boolean) => void;
  /** Draws it as a row on the page, with a line under its title and no card around it. */
  row?: { detail: ReactNode };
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
  titleWords,
  summary,
  besideTitle,
  children,
  actions,
  open,
  defaultOpen = true,
  onOpenChange,
  row,
  className,
  ...section
}: NeedsYouCardProps) {
  const titleId = useId();
  const head = cx(
    "group flex w-full min-w-0 cursor-default gap-2.5 text-left",
    row ? "items-baseline rounded-row" : "min-h-11 items-center rounded-card px-4 py-2",
  );
  const heading = (
    <>
      {row ? (
        <Mark tone="asks" />
      ) : (
        <span className="flex shrink-0 text-appr-badge-fg [&_svg]:size-4 [&_svg]:stroke-[1.75]">
          {icon}
        </span>
      )}
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span
          id={titleId}
          className={cx(
            "min-w-0 truncate text-ui group-data-panel-open:whitespace-normal group-data-panel-open:wrap-anywhere",
            !row && "font-semibold",
          )}
        >
          {title}
        </span>
        {summary ? (
          <span className="min-w-0 flex-1 truncate text-small text-muted group-data-panel-open:hidden">
            {summary}
          </span>
        ) : null}
      </span>
      {!row && (
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 stroke-[1.75] text-muted transition-[rotate] group-data-panel-open:rotate-180"
        />
      )}
    </>
  );
  return (
    <Collapsible.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}
      render={
        <section
          {...section}
          {...(titleWords === undefined
            ? { "aria-labelledby": titleId }
            : { "aria-label": titleWords })}
        />
      }
      className={cx(
        "flex min-w-0 flex-col",
        !row && "rounded-card border border-appr-border bg-fill",
        !row && className,
      )}
    >
      {titleWords !== undefined ? (
        <div className="flex min-w-0">
          <div className="relative w-full min-w-0">
            <Collapsible.Trigger
              aria-label={titleWords}
              className={cx(
                "absolute inset-0 cursor-default",
                row ? "rounded-row" : "rounded-card",
              )}
            />
            <h2 data-panel-open={open ? "" : undefined} className={head}>
              {heading}
            </h2>
          </div>
          {besideTitle}
        </div>
      ) : (
        <h2 className="flex min-w-0">
          <Collapsible.Trigger className={head}>{heading}</Collapsible.Trigger>
          {besideTitle}
        </h2>
      )}
      {row && <div className="pl-4.5 text-small text-muted">{row.detail}</div>}
      <Collapsible.Panel
        keepMounted
        className={cx(
          "flex min-w-0 flex-col gap-3 text-ui [&[hidden]]:hidden",
          row ? "pt-2 pl-4.5" : "px-4 pb-3.5",
        )}
      >
        {children}
        {actions ? <CardActions>{actions}</CardActions> : null}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
