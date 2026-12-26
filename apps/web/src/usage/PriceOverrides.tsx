import type { PriceRow } from "@whaleshark/protocol";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { plainText } from "../git/paths";
import { useAgentList } from "../new-session/agents";
import type { SessionSource, SourceState } from "../sessions";
import { Button } from "../ui/Button";
import { Select } from "../ui/SearchSelect";
import { Input } from "../ui/Input";
import { blank, changedPrices, draft, mergeDraft, validate, type Draft } from "./prices";
import { machineSave } from "../settings/machine-save";
import { connectionId } from "./usage";
import { counts } from "./report";

const labels = {
  agent: "Agent",
  model: "Model",
  input: "Input",
  output: "Output",
  cacheRead: "Cache read",
  cacheWrite: "Cache write",
};

const saves = machineSave();
const typed = new WeakMap<SessionSource, { saved: Draft[]; rows: Draft[] }>();

export function machineSettings(state: SourceState | null | undefined, machine: string) {
  if (!state) return null;
  return state.filter === undefined
    ? state.settings
    : (state.machines.find((row) => row.id === machine)?.settings ?? null);
}

export function PriceOverrides({
  source,
  machine,
  connection,
  date,
  prices,
}: {
  source: SessionSource;
  machine: string;
  connection: number;
  date: string | null;
  prices: PriceRow[];
}) {
  const { list } = useAgentList(source);
  const over = JSON.stringify(prices);
  const saved = useMemo(() => prices.map(draft), [prices]);
  const saving = saves(source);
  const [rows, setRows] = useState(() => {
    const kept = typed.get(source);
    if (!kept) return saved;
    const submitted = saving.read() === "saving" && validate(kept.rows).rows;
    if (submitted && !changedPrices(prices, submitted).length) return saved;
    return mergeDraft(kept.saved, kept.rows, saved);
  });
  const changed = JSON.stringify(rows) !== JSON.stringify(saved);
  useEffect(() => {
    if (changed) typed.set(source, { saved, rows });
    else typed.delete(source);
  }, [source, saved, rows, changed]);
  const pending = useSyncExternalStore(saving.subscribe, saving.read) === "saving";
  const [message, setMessage] = useState("");
  const prefix = useId();
  const checked = validate(rows);
  const agents = new Map([["", "Any agent"]]);
  if (list.status === "listed")
    for (const agent of list.agents) agents.set(agent.id, plainText(agent.name));
  for (const row of rows) if (!agents.has(row.agent)) agents.set(row.agent, row.agent);
  const options = Array.from(agents, ([value, label]) => ({ value, label }));
  function edit(next: Draft[]) {
    setRows(next);
    setMessage("");
  }
  async function save() {
    const settings = machineSettings(source.getState(), machine);
    if (
      !checked.rows ||
      pending ||
      !settings ||
      connectionId(source.getConnection()) !== connection ||
      JSON.stringify(settings.priceOverrides ?? []) !== over
    )
      return;
    setMessage("");
    saving.set("saving");
    try {
      const reply = await source.updateSettings({
        priceOverrides: checked.rows,
        changed: { priceOverrides: changedPrices(prices, checked.rows) },
      });
      if (reply.ok) typed.delete(source);
      setMessage(reply.ok ? "Saved." : plainText(reply.failure.message));
    } finally {
      saving.set("idle");
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <p>
        Shipped price table {date ?? "unknown"}. Prices are in US dollars per million tokens.
        Overrides change matching estimates, including past ones, but never the cost an agent
        reports. Agent-specific prices take precedence over general prices.
      </p>
      {rows.map((row, index) => (
        <div key={index} className="action-row grid grid-cols-2 gap-2 rounded-card bg-fill p-2">
          {(["agent", "model", ...counts] as const).map((field) => {
            const error = checked.errors[index]![field];
            const id = prefix + index + field;
            const props = {
              "aria-label": `Row ${index + 1} ${labels[field]}`,
              "aria-describedby": error ? id : undefined,
              value: row[field],
              disabled: pending,
            };
            function update(value: string) {
              edit(rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
            }
            return (
              <div key={field} className="min-w-0">
                <span>{labels[field]}</span>
                {field === "agent" ? (
                  <Select {...props} items={options} onValueChange={update} />
                ) : (
                  <Input
                    {...props}
                    aria-invalid={!!error}
                    maxLength={field === "model" ? 100 : 12}
                    inputMode={field === "model" ? "text" : "decimal"}
                    onChange={(event) => update(event.currentTarget.value)}
                  />
                )}
                {error && (
                  <p id={id} className="text-small">
                    {error}
                  </p>
                )}
              </div>
            );
          })}
          <Button
            disabled={pending}
            className="row-action"
            aria-label={`Remove row ${index + 1}`}
            onClick={() => edit(rows.filter((_, i) => i !== index))}
          >
            Remove
          </Button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Button disabled={pending || rows.length >= 200} onClick={() => edit([...rows, blank])}>
          Add override
        </Button>
        <Button disabled={pending || !checked.rows || !changed} onClick={() => void save()}>
          {pending ? "Saving…" : "Save"}
        </Button>
        {changed && (
          <Button disabled={pending} onClick={() => edit(saved)}>
            Discard draft
          </Button>
        )}
        {rows.length >= 200 && <span>Up to 200 overrides.</span>}
        <span role="status">{message}</span>
      </div>
    </div>
  );
}
