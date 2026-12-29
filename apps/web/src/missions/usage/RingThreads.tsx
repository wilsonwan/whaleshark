import { Button } from "../../ui/Button";
import { cx } from "../../ui/classes";
import { Revealed } from "../../ui/Revealed";
import { tokens } from "../../usage/report";
import { isAway, type ThreadDesk, useOnStore, useThreadOf } from "../thread-desk";
import { ThreadSign } from "../ThreadSign";
import { type ProjectUsage, shareOf } from "./figures";
import { useUsage } from "./reading";
import { Tokens } from "./TokenBar";

export function RingThreads({
  desk,
  part,
  onOpen,
}: {
  desk: ThreadDesk;
  part?: string;
  onOpen?: (id: string) => void;
}) {
  const { report, failure, reading } = useUsage(desk.store, desk.mission, part);
  const away = useOnStore(desk, isAway);
  const own = part !== undefined;
  const all = report ? tokens(report.totals) : 0n;
  const rows = own ? report?.threads.filter(({ id }) => id === part) : report?.threads.slice(0, 3);
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h4 className="text-ui font-medium">
          {own ? "This thread" : "Threads that used the most"}
        </h4>
        <span className="text-muted">
          {own
            ? "share of the project"
            : report && (
                <>
                  share of <Tokens count={all} /> tokens
                </>
              )}
        </span>
      </div>
      {!away && failure && (
        <div role="alert" className="flex flex-col items-start gap-1 wrap-anywhere">
          {failure}
          <Button size="small" onClick={reading.retry}>
            Try again
          </Button>
        </div>
      )}
      {rows ? (
        rows.length ? (
          <ul>
            {rows.map((row) => (
              <Row key={row.id} row={row} all={all} desk={desk} onOpen={onOpen} />
            ))}
          </ul>
        ) : (
          <p className="text-muted">
            {own ? "This thread has not used anything yet." : "No thread has used anything yet."}
          </p>
        )
      ) : away ? (
        <p className="text-muted">What was used can be read once this computer is back.</p>
      ) : (
        !failure && (
          <div role="status" className={own ? "min-h-8" : "min-h-24"}>
            <span className="text-muted">Reading what was used…</span>
          </div>
        )
      )}
    </section>
  );
}

function Row({
  row,
  all,
  desk,
  onOpen,
}: {
  row: ProjectUsage["threads"][number];
  all: bigint;
  desk: ThreadDesk;
  onOpen: ((id: string) => void) | undefined;
}) {
  const { thread } = useThreadOf(desk, row.id);
  const used = tokens(row);
  const share = shareOf(used, all);
  const line = "flex min-h-8 w-full items-center gap-2 text-left";
  const content = (
    <>
      {onOpen && thread && <ThreadSign {...thread} size="size-3.5" />}
      <span className="min-w-0 flex-1 wrap-anywhere">
        <Revealed text={row.title} controls />
      </span>
      <span className="max-w-1/2 text-right tabular-nums">
        <Tokens count={used} />
        {share && ` · ${share}`}
      </span>
    </>
  );
  return (
    <li>
      {onOpen && row.session !== null ? (
        <button
          type="button"
          className={cx(line, "rounded-row hover:bg-hover")}
          onClick={() => onOpen(row.id)}
        >
          {content}
        </button>
      ) : (
        <div className={line}>{content}</div>
      )}
    </li>
  );
}
