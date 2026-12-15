import { useEffectEvent, useEffect, useState } from "react";
import { plainText } from "../git/paths";
import { useKnownAgent } from "../new-session/agents";
import {
  useSource,
  type SourceMachine,
  type SourceState,
  type SessionSource,
} from "../sessions/data";
import { openSession } from "../sessions/open";
import { displayTitle } from "../sessions/title";
import { splitId } from "../sessions/whole-id";
import { SettingsGroup } from "../settings/SettingsGroup";
import { closeSettings } from "../shell/overlays";
import { Button } from "../ui/Button";
import { RadioGroup } from "../ui/RadioGroup";
import { Select } from "../ui/SearchSelect";
import { Tabs } from "../ui/Tabs";
import { Tooltip } from "../ui/Tooltip";
import type { Target } from "./PlanLimits";
import { PriceOverrides } from "./PriceOverrides";
import {
  combine,
  cost,
  counts,
  interval,
  tokens,
  type Query,
  type Row,
  type Figures,
} from "./report";
import { append, request, type Page } from "./report-requests";
import { connectionId } from "./usage";

const groupings = [
  { value: "model", label: "By model" },
  { value: "project", label: "By project" },
  { value: "session", label: "By session" },
] as const;
const ranges = [
  { value: "1", label: "Today" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
] as const;

function Cost({ row }: { row: Figures }) {
  return (
    <>
      {cost(row)}
      {BigInt(row.unpricedTokens) > 0n && (
        <span> · {BigInt(row.unpricedTokens).toLocaleString("en-GB")} unpriced tokens</span>
      )}
    </>
  );
}

function Identity({
  row,
  target,
  id,
  opening,
  onOpen,
}: {
  row: Row;
  target: Target;
  id: string;
  opening: boolean;
  onOpen: (row: Row | null) => void;
}) {
  const source = target.usage.source;
  const agent = useKnownAgent(source, "agent" in row ? row.agent : "");

  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!opening || !("session" in row)) return;
    const whole = source.forMachine ? id + "/" + row.session : row.session;
    function finish() {
      const session = source.getState()?.sessions.find((s) => s.id === whole);
      if (!session || connectionId(source.getConnection()) !== target.connection) {
        onOpen(null);
        setFailed(true);
        return;
      }
      closeSettings();
      openSession(source, session);
    }
    if (source.getState()?.sessions.some((s) => s.id === whole)) {
      finish();
      return;
    }
    return source.showReference(whole, finish);
  }, [opening, row, id, source, target.connection, onOpen]);
  if ("project" in row)
    return (
      <Tooltip content={plainText(row.project)}>
        <span>{plainText(row.name)}</span>
      </Tooltip>
    );
  const name = plainText(agent?.name ?? row.agent);
  if ("model" in row)
    return (
      <>
        {name} · {row.model ?? "Unknown model"}
      </>
    );
  return (
    <>
      <Button
        disabled={opening}
        onClick={() => {
          onOpen(row);
          setFailed(false);
        }}
      >
        {plainText(displayTitle(row.title))}
      </Button>{" "}
      · {name}
      {opening && <span> Opening…</span>}
      {failed && <span role="alert"> Could not open this session.</span>}
    </>
  );
}

interface Contributor {
  machine: SourceMachine;
  target?: Target;
}

function Results({
  contributors,
  days,
  by,
  project,
  onSupport,
}: {
  contributors: Contributor[];
  days: number;
  by: Query["by"];
  project?: string;
  onSupport: (page: Page) => void;
}) {
  const [query] = useState<Query>(() => ({
    ...interval(days),
    by,
    offset: 0,
    ...(project !== undefined && { project }),
  }));
  const [opening, setOpening] = useState<Row | null>(null);
  const [pages, setPages] = useState(new Map<string, Page>());
  const [pending, setPending] = useState(() => new Set(contributors.map((c) => c.machine.id)));
  function load(id: string) {
    setPending((before) => new Set(before).add(id));
  }
  const successful = contributors.flatMap(({ machine, target }) => {
    const report = pages.get(machine.id)?.report;
    return report && target ? [{ machine, target, report }] : [];
  });
  const missing = contributors.filter((c) => !pages.get(c.machine.id)?.report);
  const totals = successful.filter((c) => c.report.totals.turns > 0).map((c) => c.report.totals);
  const total = totals.length ? combine(totals) : null;
  const rows = successful
    .flatMap(({ machine, target, report }) =>
      report.rows.map((row, index) => ({ machine, target, row, index, size: tokens(row) })),
    )
    .sort((a, b) => (a.size === b.size ? 0 : a.size > b.size ? -1 : 1));
  const more = successful.filter(
    ({ machine, report }) =>
      report.next !== null && !pending.has(machine.id) && !pages.get(machine.id)?.error,
  );
  return (
    <div className="flex flex-col gap-2 wrap-anywhere">
      {contributors.length > 1 && (
        <p>Each saved connection counts separately, even on the same server.</p>
      )}
      {contributors.map(({ machine: { id, name }, target }) => {
        const page = pages.get(id);
        const report = page?.report;
        const busy = pending.has(id);
        return (
          <div key={id}>
            {target && busy && (
              <ReadPage
                source={target.usage.source}
                query={query}
                page={page}
                receive={(next) => {
                  setPages((before) => new Map(before).set(id, next));
                  setPending((before) => {
                    const after = new Set(before);
                    after.delete(id);
                    return after;
                  });
                  if (contributors.length === 1) onSupport(next);
                }}
              />
            )}
            <strong className={target ? "font-medium" : "text-muted"}>{plainText(name)}</strong>{" "}
            {report && (
              <>
                {report.pricesAsOf && (
                  <span className="text-meta text-muted">Price table {report.pricesAsOf} </span>
                )}
                {report.overridden > 0 && <span>{report.overridden} overrides </span>}
                {report.totals.turns ? <Cost row={report.totals} /> : null}{" "}
              </>
            )}
            {!target ? null : busy ? (
              "Loading usage…"
            ) : page?.error ? (
              <>
                <span role="alert">{plainText(page.error)}</span>{" "}
                <Button onClick={() => load(id)}>Retry</Button>
              </>
            ) : null}
            {page?.truncated && <p>More rows may exist. Choose a narrower filter.</p>}
          </div>
        );
      })}
      {successful.length > 0 && missing.length > 0 && (
        <p>Partial totals. Missing {missing.map((c) => plainText(c.machine.name)).join(", ")}.</p>
      )}
      {total ? (
        <div className="flex flex-wrap gap-4 font-semibold">
          <span>Total tokens {tokens(total).toLocaleString("en-GB")}</span>
          <span>
            Cache hit rate{" "}
            {total.cacheHitRate === null
              ? "Not available"
              : total.cacheHitRate.toLocaleString("en-GB", {
                  style: "percent",
                  maximumFractionDigits: 2,
                })}
          </span>
          <span>
            <Cost row={total} />
          </span>
        </div>
      ) : (
        successful.length > 0 && <p>No usage was reported in this time.</p>
      )}
      {rows.length > 0 && (
        <div className="overflow-auto">
          <table className="w-full text-right text-small tabular-nums">
            <thead>
              <tr>
                {["Machine", query.by, "Input", "Output", "Cache read", "Cache write", "Cost"].map(
                  (h) => (
                    <th key={h} className="p-1 capitalize">
                      {h}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ machine, target, row, index }) => (
                <tr key={machine.id + "/" + index} className="hover:bg-hover">
                  <td>{plainText(machine.name)}</td>
                  <td className="p-2 text-left">
                    <Identity
                      row={row}
                      target={target}
                      id={machine.id}
                      opening={opening === row}
                      onOpen={setOpening}
                    />
                  </td>
                  {counts.map((k) => (
                    <td className="p-1" key={k}>
                      {BigInt(row[k]).toLocaleString("en-GB")}
                    </td>
                  ))}
                  <td>
                    <Cost row={row} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more.length > 0 && (
        <Button onClick={() => more.forEach((c) => load(c.machine.id))}>Show more</Button>
      )}
    </div>
  );
}

function ReadPage({
  source,
  query,
  page,
  receive,
}: {
  source: SessionSource;
  query: Query;
  page?: Page;
  receive: (page: Page) => void;
}) {
  const onPage = useEffectEvent(receive);
  useEffect(() => {
    const params = { ...query, offset: page?.report?.next ?? 0 };
    return request(source, params, (outcome) => onPage(append(page ?? {}, params, outcome)));
  }, [source, query, page]);
  return null;
}

export function Reports({
  machines,
  live,
  state,
  refresh,
}: {
  machines: readonly SourceMachine[];
  live: Map<string, Target>;
  state: SourceState;
  refresh: number;
}) {
  const source = useSource();
  const [days, setDays] = useState<"7" | "1" | "30">("7");
  const [by, setBy] = useState<Query["by"]>("model");
  const [project, setProject] = useState("");
  const projects = state.projects.filter((p) => machines.some((m) => m.id === p.machine));
  const selected = projects.find((p) => p.id === project);
  if (project && !selected) setProject("");
  const contributors = machines
    .filter((m) => !selected || selected.machine === m.id)
    .map((machine) => ({ machine, target: live.get(machine.id) }));
  const [owner, setOwner] = useState({ source, version: 0 });
  if (owner.source !== source) setOwner({ source, version: owner.version + 1 });
  const machineKey = JSON.stringify([
    owner.version,
    state.filter,
    contributors.map(({ machine, target }) => [
      machine.id,
      target?.usage.source.routeKey,
      target?.connection,
    ]),
  ]);
  const key = JSON.stringify([
    machineKey,
    refresh,
    days,
    by,
    selected?.id,
    contributors.map(({ machine }) => machine.settings?.priceOverrides ?? []),
  ]);
  const chosen = state.filter === null ? undefined : contributors[0];
  const [support, setSupport] = useState<{
    machineKey: string;
    source: SessionSource;
    date: string | null;
  }>();
  const panel = (
    <Results
      key={key}
      contributors={contributors}
      days={Number(days)}
      by={by}
      project={source.forMachine && selected ? splitId(selected.id)?.id : selected?.id}
      onSupport={(page) => {
        if (chosen?.target && page.report && !page.unsupported)
          setSupport({
            machineKey,
            source: chosen.target.usage.source,
            date: page.report.pricesAsOf,
          });
        else if (page.unsupported) setSupport(undefined);
      }}
    />
  );
  return (
    <>
      <SettingsGroup title="Tokens and cost">
        <div className="flex min-w-0 flex-col gap-3 px-3 py-2">
          <RadioGroup
            aria-label="Time range"
            options={ranges}
            value={days}
            onValueChange={setDays}
            className="flex-row! flex-wrap"
          />
          <Select
            aria-label="Project"
            items={[
              { value: "", label: "All projects" },
              ...projects.map((p) => ({
                value: p.id,
                label: plainText(p.name + " · " + liveName(p.machine, machines)),
              })),
            ]}
            value={selected?.id ?? ""}
            onValueChange={setProject}
          />
          <Tabs
            aria-label="Group usage by"
            tabs={groupings.map((g) => ({ ...g, panel: g.value === by ? panel : undefined }))}
            value={by}
            onValueChange={setBy}
          />
        </div>
      </SettingsGroup>
      <SettingsGroup title="Price overrides">
        {state.filter === null ? (
          <p className="px-3 py-2">Choose one machine to edit prices.</p>
        ) : chosen?.machine.settings &&
          chosen.target &&
          support?.machineKey === machineKey &&
          support.source === chosen.target.usage.source ? (
          <PriceOverrides
            key={JSON.stringify([machineKey, chosen.machine.settings.priceOverrides ?? []])}
            machine={chosen.machine.id}
            connection={chosen.target.connection}
            source={support.source}
            date={support.date}
            prices={chosen.machine.settings.priceOverrides ?? []}
          />
        ) : (
          <p className="px-3 py-2">
            Price overrides require a connected machine with settings and usage reports.
          </p>
        )}
      </SettingsGroup>
    </>
  );
}

function liveName(id: string, machines: readonly SourceMachine[]) {
  return machines.find((m) => m.id === id)?.name ?? id;
}
