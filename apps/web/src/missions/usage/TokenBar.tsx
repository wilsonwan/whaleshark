import { cx } from "../../ui/classes";
import { compact, mix } from "../../usage/mix";
import { tokens } from "../../usage/report";
import { type Kinds, kinds } from "./figures";

const looks = kinds.map((kind) => mix.find(({ key }) => key === kind)!);

export function TokenBar({ used, isWide }: { used: Kinds; isWide: boolean }) {
  const all = tokens(used);
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div aria-hidden className="flex h-2 gap-px overflow-hidden rounded-full bg-line">
        {looks.map(({ key, color }) => {
          const size = BigInt(used[key]);
          return (
            size > 0n && (
              <span
                key={key}
                data-kind={key}
                className="h-full min-w-0.5 basis-0"
                style={{ flexGrow: Number((size * 100_000n) / all), background: color }}
              />
            )
          );
        })}
      </div>
      <ul
        aria-label="Kinds of tokens"
        className={cx("grid gap-x-4 gap-y-1 text-small", isWide ? "grid-cols-4" : "grid-cols-2")}
      >
        {looks.map(({ key, label, color }) => (
          <li key={key} className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-mark"
              style={{ background: color }}
            />
            <span className="text-muted">{label}</span>
            <Tokens className="ms-auto" count={BigInt(used[key])} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A number of tokens written short, with the whole one as its tooltip. */
export function Tokens({ count, className }: { count: bigint; className?: string }) {
  return (
    <span title={count.toLocaleString()} className={cx("wrap-anywhere tabular-nums", className)}>
      {compact.format(count)}
    </span>
  );
}
