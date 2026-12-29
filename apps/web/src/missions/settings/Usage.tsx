import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { TooOld } from "../../connection";
import { openThread } from "../../sessions";
import { Button } from "../../ui/Button";
import { tokens } from "../../usage/report";
import { useLibrary } from "../library-store";
import { CopyReport } from "../usage/CopyReport";
import { hasUsedThread, madeBy, type ProjectUsage, usedRows } from "../usage/figures";
import { useUsedNames } from "../usage/names";
import { useReadAfterTurns, useUsage } from "../usage/reading";
import { reportText } from "../usage/report-text";
import { TokenBar, Tokens } from "../usage/TokenBar";
import { UsedTable } from "../usage/UsedTable";
import { useSettings } from "./context";

const patienceMs = 300;

export function Usage() {
  const { project, detail, locked, isWide, leave } = useSettings();
  const { store, machine, id, data } = project;
  const { hasUsage, hasLibrary } = store.snapshot();
  const { report, failure, reading } = useUsage(store, id);
  useReadAfterTurns(reading, machine, id);
  const { list, library, failure: libraryFailure } = useLibrary(store, id);
  const away = locked === "away";
  const nameOf = useUsedNames(hasUsage ? report : undefined, away);
  const countFiles = () => store.library(id)?.files;
  const fileCount = useSyncExternalStore(store.subscribeLibrary, countFiles, countFiles);
  const files = hasLibrary ? (fileCount ?? 0) : undefined;
  const rows =
    report &&
    usedRows(
      report,
      madeBy(hasLibrary ? list?.entries : undefined, detail.parts),
      data.archivedAt === null,
    );
  const text =
    report &&
    rows &&
    (!files || list || away
      ? () =>
          reportText(
            {
              title: data.title,
              at: Date.now(),
              done: data.done,
              files,
              totals: report.totals,
              rows,
            },
            nameOf,
          )
      : undefined);
  return (
    <>
      <Titled title="Activity" beside={hasUsage && <CopyReport text={text} />}>
        <dl className="flex flex-wrap gap-x-12 gap-y-3">
          <Figure label="Threads done" count={data.done} />
          {files !== undefined && <Figure label="Files" count={files} />}
        </dl>
      </Titled>
      {!hasUsage ? (
        <TooOld machine={machine} className="text-muted">
          The Whaleshark on this computer is too old to say what each thread used.
        </TooOld>
      ) : (
        <>
          {!away && failure && <ReadFailure failure={failure} retry={reading.retry} />}
          {!away && hasLibrary && libraryFailure && (
            <ReadFailure failure={libraryFailure} retry={library.retry} />
          )}
          {report && rows ? (
            <Used
              report={report}
              isWide={isWide}
              rows={rows}
              onOpen={(thread) => leave(() => openThread(machine, id, thread))}
            />
          ) : away ? (
            <p className="text-muted">What was used can be read once it is back.</p>
          ) : (
            !failure && <Shapes />
          )}
        </>
      )}
    </>
  );
}

function Used({
  report,
  rows,
  isWide,
  onOpen,
}: {
  report: ProjectUsage;
  rows: ReturnType<typeof usedRows>;
  isWide: boolean;
  onOpen: (thread: string) => void;
}) {
  return (
    <>
      <Titled
        title="Tokens"
        beside={<Tokens className="font-medium" count={tokens(report.totals)} />}
      >
        <TokenBar used={report.totals} isWide={isWide} />
      </Titled>
      <div className="flex min-w-0 flex-col gap-3">
        <UsedTable rows={rows} isWide={isWide} onOpen={onOpen} />
        {!hasUsedThread(report) && <p>No thread has used anything yet.</p>}
        <p className="text-small text-muted">A turn counts when it has ended.</p>
      </div>
    </>
  );
}

function ReadFailure({ failure, retry }: { failure: string; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      {failure}
      <Button size="small" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

function Titled({
  title,
  beside,
  children,
}: {
  title: string;
  beside: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-7 min-w-0 items-center justify-between gap-3">
        <h4 id={id} className="text-ui font-medium">
          {title}
        </h4>
        {beside}
      </div>
      {children}
    </section>
  );
}

function Figure({ label, count }: { label: string; count: number }) {
  return (
    <div className="flex flex-col-reverse gap-0.5">
      <dt className="text-small text-muted">{label}</dt>
      <dd className="text-heading">
        <Tokens count={BigInt(count)} />
      </dd>
    </div>
  );
}

function Shapes() {
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), patienceMs);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div role="status" className="flex flex-col gap-6">
      <span className="sr-only">Reading what was used…</span>
      {isLate && (
        <>
          <span aria-hidden className="h-2 rounded-full bg-line" />
          <span aria-hidden className="flex flex-col gap-3">
            {["w-3/5", "w-4/5", "w-2/3"].map((width) => (
              <span key={width} className={`h-4 rounded-mark bg-line ${width}`} />
            ))}
          </span>
        </>
      )}
    </div>
  );
}
