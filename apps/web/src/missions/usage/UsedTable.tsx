import { useId, useState } from "react";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/classes";
import type { UsedRow } from "./figures";
import { Tokens } from "./TokenBar";

const shownRows = 5;

export function UsedTable({
  rows,
  isWide,
  onOpen,
}: {
  rows: readonly UsedRow[];
  isWide: boolean;
  onOpen: (thread: string) => void;
}) {
  const [isWhole, setWhole] = useState(false);
  const id = useId();
  const [order, setOrder] = useState<readonly string[]>();
  const hidden = rows.length - shownRows;
  const positions = new Map(order?.map((key, i) => [key, i]));
  const position = (row: UsedRow) => positions.get(row.key) ?? positions.size;
  const sorted = order ? rows.toSorted((a, b) => position(a) - position(b)) : rows;
  const column = "py-1.5 align-top font-normal";
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <table id={id} className="w-full table-fixed border-collapse text-left">
        <thead className="text-small text-muted">
          <tr className="border-b border-line">
            <th scope="col" className={column}>
              Threads
            </th>
            {isWide && (
              <th scope="col" className={cx(column, "w-40 px-3")}>
                Made
              </th>
            )}
            <th scope="col" className={cx(column, "w-20 text-right")}>
              Tokens
            </th>
            <th scope="col" className={cx(column, "w-16 text-right")}>
              Share
            </th>
          </tr>
        </thead>
        <tbody
          className="divide-y divide-line"
          onFocus={() => setOrder((before) => before ?? rows.map((row) => row.key))}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setOrder(undefined);
          }}
        >
          {(isWhole ? sorted : sorted.slice(0, shownRows)).map((row) => (
            <tr key={row.key}>
              <th scope="row" className={column}>
                {row.opens === undefined ? (
                  <span className="wrap-anywhere">{row.name}</span>
                ) : (
                  <button
                    type="button"
                    className="max-w-full rounded-mark text-left wrap-anywhere decoration-line-strong underline-offset-2 hover:underline focus-visible:underline"
                    onClick={() => onOpen(row.opens!)}
                  >
                    {row.name}
                  </button>
                )}
                {!isWide && row.made.length > 0 && (
                  <span className="block text-small text-muted">{row.made.join(" · ")}</span>
                )}
              </th>
              {isWide && (
                <td className={cx(column, "px-3 text-small text-muted")}>{row.made.join(" · ")}</td>
              )}
              <td className={cx(column, "text-right")}>
                <Tokens count={row.tokens} />
              </td>
              <td className={cx(column, "text-right text-muted tabular-nums")}>{row.share}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 && (
        <Button
          variant="quiet"
          size="small"
          aria-expanded={isWhole}
          aria-controls={id}
          onClick={() => setWhole(!isWhole)}
        >
          {isWhole ? "Show fewer" : `Show ${hidden} more`}
        </Button>
      )}
    </div>
  );
}
