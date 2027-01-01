import { ChevronRight } from "lucide-react";
import { useId, type ReactNode } from "react";
import { cx } from "../ui/classes";
import { settingNameMark } from "./reveal";

export function SettingsGroup({
  title,
  label,
  caption,
  note,
  actions,
  children,
}: {
  title?: string;
  /** Names the section when it has no title. */
  label?: string;
  /** Follows the title on its line, and describes the section. */
  caption?: ReactNode;
  /** A line under the header. */
  note?: ReactNode;
  /** Controls at the end of the header line. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const captionId = useId();
  return (
    <section
      aria-labelledby={title ? id : undefined}
      aria-label={title ? undefined : label}
      aria-describedby={caption ? captionId : undefined}
      className="flex flex-col gap-1"
    >
      {title || caption || actions ? (
        <div className="flex flex-wrap items-center min-h-8 justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-small text-muted">
            {title ? (
              <h3 id={id} className="text-ui font-semibold text-primary">
                {title}
              </h3>
            ) : null}
            {caption ? (
              <>
                <span aria-hidden>·</span>
                <p id={captionId} className="min-w-0 wrap-anywhere">
                  {caption}
                </p>
              </>
            ) : null}
          </div>
          {actions ? (
            <div className="ml-auto flex flex-wrap justify-end gap-2">{actions}</div>
          ) : null}
        </div>
      ) : null}
      {note}
      <div className="-mx-3.5 flex flex-col">{children}</div>
    </section>
  );
}

export function SettingsRow({
  name,
  description,
  lines,
  note,
  control,
  below,
  failure,
  list = false,
}: {
  name: string;
  description?: ReactNode;
  /** What else there is to know about the value, a line each. */
  lines?: readonly string[];
  /** Follows the lines. */
  note?: ReactNode;
  /** Receives the id of the name, to label the control with. */
  control: (nameId: string) => ReactNode;
  /** A control that takes the width of the row, under its name. It receives the same id. */
  below?: (nameId: string) => ReactNode;
  failure?: string | null;
  /** Whether the control is a list in a box. The name then stands level with its first entry. */
  list?: boolean;
}) {
  const id = useId();
  return (
    <div
      {...{ [settingNameMark]: name }}
      className="flex flex-col rounded-row transition-colors duration-500 data-found:bg-accent-soft"
    >
      <div
        className={cx(
          "flex min-h-11 flex-wrap gap-x-4 gap-y-1.5 px-3.5 py-1.5",
          list ? "items-start" : "items-center",
        )}
      >
        <div className={cx("flex min-w-28 flex-1 flex-col", list && "pt-2.5")}>
          <span id={id} className="text-ui">
            {name}
          </span>
          {description ? (
            <span className="min-w-0 text-small text-muted">{description}</span>
          ) : null}
          {lines?.map((line) => (
            <span key={line} className="text-small text-muted wrap-anywhere">
              {line}
            </span>
          ))}
          {note}
        </div>
        <div className="ml-auto flex max-w-full items-center">{control(id)}</div>
      </div>
      {below ? <div className="px-3.5 pb-2">{below(id)}</div> : null}
      {failure ? (
        <p
          role="alert"
          className="px-3.5 pb-2.5 text-small whitespace-pre-line text-error wrap-anywhere"
        >
          {failure}
        </p>
      ) : null}
    </div>
  );
}

/** What few people need, folded away at the end of a page. A setting found in it opens it. */
export function SettingsMore({
  children,
  label = "More",
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <details aria-label={label} className="group/more">
      <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 text-ui font-semibold">
        <ChevronRight
          aria-hidden
          className="size-4 text-muted transition-transform group-open/more:rotate-90"
        />
        {label}
      </summary>
      <div className="-mx-3.5 mt-1 flex flex-col">{children}</div>
    </details>
  );
}

export function SettingsPageBody({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-5">{children}</div>;
}
