import type { PriceRow } from "@whaleshark/protocol";
import { useId, useState } from "react";
import { plainText } from "../git/paths";
import { useAgentList } from "../new-session/agents";
import type { SessionSource } from "../sessions/data";
import { Button } from "../ui/Button";
import { Select } from "../ui/SearchSelect";
import { Input } from "../ui/Input";
import { blank, draft, validate, type Draft } from "./prices";
import { connectionId, usageOf, useUsage } from "./usage";
import { counts } from "./report";

const labels = {
  agent: "Agent",
  model: "Model",
  input: "Input",
  output: "Output",
  cacheRead: "Cache read",
  cacheWrite: "Cache write",
};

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
  const [rows, setRows] = useState(() => prices.map(draft));
  const usage = usageOf(source);
  useUsage(usage);
  const pending = usage.savingPrices;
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
    const current = source.getState();
    if (
      !checked.rows ||
      pending ||
      !current?.settings ||
      (current.filter !== undefined && current.filter !== machine) ||
      connectionId(source.getConnection()) !== connection ||
      JSON.stringify(current.settings.priceOverrides ?? []) !== JSON.stringify(prices)
    )
      return;
    setMessage("");
    const reply = await usage.savePrices(checked.rows);
    if (reply) setMessage(reply.ok ? "Saved." : plainText(reply.failure.message));
  }
  return (
    <div className="flex flex-col gap-3 p-3.5">
      <p>
        Shipped price table {date ?? "unknown"}. Prices are in US dollars per million tokens.
        Overrides change matching estimates, including past ones, but never the cost an agent
        reports. Agent-specific prices take precedence over general prices.
      </p>
      {rows.map((row, index) => (
        <div key={index} className="action-row grid grid-cols-2 gap-2 rounded-lg bg-surface p-2">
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
        <Button
          disabled={
            pending || !checked.rows || JSON.stringify(rows) === JSON.stringify(prices.map(draft))
          }
          onClick={() => void save()}
        >
          {pending ? "Saving…" : "Save"}
        </Button>
        {rows.length >= 200 && <span>Up to 200 overrides.</span>}
        <span role="status">{message}</span>
      </div>
    </div>
  );
}
