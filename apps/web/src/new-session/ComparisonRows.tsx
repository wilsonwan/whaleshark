import type { ComparisonRequest, ComparisonResult } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import type { Draft } from "../composer";
import { showSession, type SessionSource } from "../sessions";
import { claim, release } from "./start-next";
import { Revealed } from "../ui/Revealed";
import { Button } from "../ui/Button";
import { remember } from "./memory";
import { giveToSession } from "./start";
import type { ModelRow } from "./model-sections";

interface Report {
  request: ComparisonRequest;
  names: string[];
  origin: string;
  at: number;
  error?: string;
  results?: ComparisonResult["results"];
}

function comparisons(draft: Draft) {
  let reports: Report[] = [];
  let selection: ModelRow[] | null = null;
  const listeners = new Set<() => void>();
  function update(report: Report) {
    reports = [report, ...reports.filter((r) => r.at !== report.at)];
    [...listeners].forEach((listener) => listener());
  }
  async function run(source: SessionSource, { request, names, at, origin }: Report) {
    const report = { request, names, at, origin };
    claim(report);
    update(report);
    const reply = await source.startComparison(request).finally(() => release(report));
    if (!reply.ok) {
      update({ ...report, error: reply.failure.message });
      return;
    }
    const { results } = reply.value;
    if (results.length !== names.length) {
      update({ ...report, error: "The computer returned an incomplete result." });
      return;
    }
    if (results.every((r) => r.state === "started")) draft.settleKept(at, null);
    else draft.settleKept(at, { uncertainRemoval: undefined });
    update({ ...report, results });
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => reports,
    selected: () => selection,
    select(rows: ModelRow[] | null) {
      selection = rows;
      [...listeners].forEach((listener) => listener());
    },
    dismiss(report: Report) {
      reports = reports.filter((r) => r !== report);
      [...listeners].forEach((listener) => listener());
    },
    run,
    start(
      source: SessionSource,
      origin: string,
      words: string,
      request: ComparisonRequest,
      rows: ModelRow[],
    ) {
      const at = Math.max(draft.nextKeptAt, ...reports.map((report) => report.at + 1));
      if (!draft.exchange(undefined, { words, at, uncertain: true })) return false;
      if (!source.forMachine) remember({ draft: "" });
      void run(source, {
        request,
        at,
        origin,
        names: rows.map((row) => row.agent + " / " + row.name),
      });
      return true;
    },
  };
}
const history = new WeakMap<Draft, ReturnType<typeof comparisons>>();
export function comparisonsFor(draft: Draft) {
  let store = history.get(draft);
  if (!store) {
    store = comparisons(draft);
    history.set(draft, store);
  }
  return store;
}

export function ComparisonRows({
  draft,
  source,
  machine,
  connected,
}: {
  draft: Draft;
  source: SessionSource;
  machine: string;
  connected: boolean;
}) {
  const store = comparisonsFor(draft);
  const reports = useSyncExternalStore(store.subscribe, store.read);
  return reports.map((report) => {
    const { request, names, results, error } = report;
    const count = results?.filter((r) => r.state !== "not-started").length;
    return (
      <section
        key={request.key}
        aria-live="polite"
        className="mt-3 rounded-card border border-line p-3 text-small wrap-anywhere"
      >
        <p>
          Compare {request.key.slice(0, 8)} · <Revealed text={request.text.slice(0, 80)} />
          {results && (
            <Button variant="quiet" size="small" onClick={() => store.dismiss(report)}>
              Dismiss results
            </Button>
          )}
        </p>
        {error ? (
          <>
            <p>{error} Your message is saved. Check the result before sending again.</p>
            <Button disabled={!connected} onClick={() => void store.run(source, report)}>
              Check results
            </Button>
          </>
        ) : !results ? (
          <p>Starting {names.length} sessions…</p>
        ) : (
          <>
            <p>
              {count} of {names.length} sessions started
            </p>
            {results.map((result, index) => (
              <div key={JSON.stringify(request.choices[index])}>
                {result.state === "not-started" ? (
                  names[index]
                ) : (
                  <Button
                    size="small"
                    disabled={!connected}
                    onClick={() => showSession(source, result.session)}
                  >
                    Open {names[index]}
                  </Button>
                )}
                {result.state !== "started" && (
                  <span className="text-error">
                    {" "}
                    <Revealed text={result.error.message} />
                  </span>
                )}
                {result.state === "not-sent" && (
                  <Button
                    disabled={!connected}
                    size="small"
                    onClick={() => {
                      giveToSession(
                        { id: result.session, machine },
                        request.text,
                        [],
                        result.error,
                      );
                      showSession(source, result.session);
                    }}
                  >
                    Recover message in {names[index]}
                  </Button>
                )}
              </div>
            ))}
            {results.some((r) => r.state !== "started") && (
              <p>Your message is saved below. Choose only the models that still need it.</p>
            )}
          </>
        )}
      </section>
    );
  });
}
