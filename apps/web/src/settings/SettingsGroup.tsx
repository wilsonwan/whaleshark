import { settingNameMark } from "./reveal";
import { useId, type ReactNode } from "react";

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
      className="flex flex-col gap-2"
    >
      {title || caption || actions ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pr-3.5 pl-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-small text-muted">
            {title ? (
              <h3 id={id} className="font-medium">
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
      <div className="flex flex-col  rounded-xl bg-elevated py-1">{children}</div>
    </section>
  );
}

export function SettingsRow({
  name,
  description,
  lines,
  control,
  below,
  failure,
}: {
  name: string;
  description?: ReactNode;
  /** What else there is to know about the value, a line each. */
  lines?: readonly string[];
  /** Receives the id of the name, to label the control with. */
  control: (nameId: string) => ReactNode;
  /** A control that takes the width of the row, under its name. It receives the same id. */
  below?: (nameId: string) => ReactNode;
  failure?: string | null;
}) {
  const id = useId();
  return (
    <div
      {...{ [settingNameMark]: name }}
      className="flex flex-col rounded-md transition-colors duration-500 data-found:bg-accent-soft"
    >
      <div className="flex items-center gap-4 px-3.5 py-1.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <span id={id} className="text-ui font-medium">
            {name}
          </span>
          {description ? (
            <span className="min-w-0 truncate text-small text-muted">{description}</span>
          ) : null}
          {lines?.map((line) => (
            <span key={line} className="text-small text-muted wrap-anywhere">
              {line}
            </span>
          ))}
        </div>
        <div className="flex shrink-0 items-center">{control(id)}</div>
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

export function SettingsPageBody({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-3">{children}</div>;
}
