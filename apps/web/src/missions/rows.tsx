import type { ReactNode } from "react";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { PartTone } from "./words";

const tones: Record<PartTone | "asks", string> = {
  asks: "bg-highlight-icon",
  working: "bg-working",
  failed: "bg-error",
  done: "bg-done",
  next: "bg-line-strong",
};

/** One thing of a mission: what it is, how it stands under it, and what to press. */
export function ItemRow({
  tone,
  title,
  detail,
  onOpen,
  children,
}: {
  tone?: keyof typeof tones;
  title: string;
  detail?: ReactNode;
  onOpen?: (() => void) | undefined;
  children?: ReactNode;
}) {
  const words = (
    <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
      <span className="text-ui">
        <Revealed text={title} />
      </span>
      {detail && <span className="text-small text-muted">{detail}</span>}
    </span>
  );
  const dot = tone && (
    <span
      aria-hidden
      data-mark={tone}
      className={cx("size-2 shrink-0 translate-y-1.5 rounded-full", tones[tone])}
    />
  );
  const line = "flex min-w-0 items-start gap-2.5 text-left";
  return (
    <li className="flex min-w-0 flex-col gap-2">
      {onOpen ? (
        <button
          type="button"
          className={cx(line, "-mx-2 rounded-row px-2 py-1 hover:bg-hover")}
          onClick={onOpen}
        >
          {dot}
          {words}
        </button>
      ) : (
        <div className={cx(line, "py-1")}>
          {dot}
          {words}
        </div>
      )}
      {children && (
        <div className={cx("flex min-w-0 flex-wrap items-center gap-2", tone && "pl-4.5")}>
          {children}
        </div>
      )}
    </li>
  );
}

export function RowGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1.5">
      <h3 className="text-small font-medium text-muted">{title}</h3>
      <ul className="flex min-w-0 flex-col gap-1.5">{children}</ul>
    </section>
  );
}

export function Failure({ children }: { children: string }) {
  return children ? (
    <p role="alert" className="text-small text-error wrap-anywhere">
      <Revealed text={children} controls />
    </p>
  ) : null;
}
