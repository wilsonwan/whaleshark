import type { ModelAlias, PriceRow } from "@whaleshark/protocol";
import { useEffect, useId, useRef, useMemo, useState, useSyncExternalStore } from "react";
import { plainText } from "../git/paths";
import { useAgentList } from "../new-session/agents";
import type { SessionSource } from "../sessions";
import { Button } from "../ui/Button";
import { Select } from "../ui/SearchSelect";
import { Input } from "../ui/Input";
import { blank, changedPrices, drafts, mergeDraft, validate, type Draft } from "./prices";
import { machineSave } from "../settings/machine-save";
import { connectionId, machineSettings } from "./usage";
import { counts } from "./report";

const labels = {
  agent: "Agent",
  model: "Model",
  countAs: "Count as",
  input: "Input",
  output: "Output",
  cacheRead: "Cache read",
  cacheWrite: "Cache write",
};

const saves = machineSave();
const typed = new WeakMap<SessionSource, { saved: Draft[]; rows: Draft[] }>();

export default function PriceOverrides({
  source,
  machine,
  connection,
  date,
  prices,
  aliases,
  selected,
  known,
  message,
  notify,
  clearSelection,
  local,
}: {
  aliases?: ModelAlias[];
  known: string[];
  selected?: { agent: string; model: string };
  message: string;
  notify: (message: string) => void;
  clearSelection: () => void;
  local: boolean;
  source: SessionSource;
  machine: string;
  connection: number;
  date: string | null;
  prices: PriceRow[];
}) {
  const { list } = useAgentList(source);
  const over = JSON.stringify([prices, aliases]);
  const saved = useMemo(() => drafts(prices, aliases ?? []), [prices, aliases]);
  const saving = saves(source);
  const [{ rows, prefill }, setEditor] = useState<{ rows: Draft[]; prefill?: Draft }>(() => {
    const kept = typed.get(source);
    const submitted = kept && saving.read() === "saving" && validate(kept.rows, prices);
    if (
      submitted &&
      submitted.rows &&
      !changedPrices(prices, submitted.rows).length &&
      !changedPrices(aliases ?? [], submitted.aliases).length
    )
      return { rows: saved };
    const current = kept ? mergeDraft(kept.saved, kept.rows, saved) : saved;
    if (
      selected &&
      !current.some(
        (r) => r.agent === selected.agent && r.model.toLowerCase() === selected.model.toLowerCase(),
      )
    ) {
      const general = current.find(
        (r) => !r.agent && r.model.toLowerCase() === selected.model.toLowerCase(),
      );
      const preview = { ...(general ?? blank), ...selected, countAs: "" };
      return { rows: [preview, ...current], prefill: preview };
    }
    return { rows: current };
  });
  const draft = useMemo(
    () => (prefill && rows[0] === prefill ? rows.slice(1) : rows),
    [rows, prefill],
  );
  const selectedIndex = rows.findIndex(
    (r) =>
      selected &&
      r.agent === selected.agent &&
      r.model.toLowerCase() === selected.model.toLowerCase(),
  );
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => {
    if (changed) typed.set(source, { saved, rows: draft });
    else typed.delete(source);
  }, [source, saved, draft, changed]);
  const pending = useSyncExternalStore(saving.subscribe, saving.read) === "saving";
  const [undo, setUndo] = useState<{ index: number; row: Draft; removed: boolean }>();
  const suggestions = new Set(
    [...known, ...rows.flatMap((row) => [row.model, row.countAs])].filter(Boolean),
  );
  const prefix = useId();
  const selectedRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) selectedRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  const checked = validate(draft, prices);
  if (rows.length !== draft.length) checked.errors.unshift({});
  const unsupported = !aliases && checked.aliases.length > 0;
  const agents = new Map([["", "Any agent"]]);
  if (list.status === "listed")
    for (const agent of list.agents) agents.set(agent.id, plainText(agent.name));
  for (const row of rows) if (!agents.has(row.agent)) agents.set(row.agent, row.agent);
  const options = Array.from(agents, ([value, label]) => ({ value, label }));
  function edit(next: Draft[]) {
    setEditor({ rows: next, prefill });
    notify("");
  }
  async function save() {
    const settings = machineSettings(source.getState(), machine);
    if (
      !checked.rows ||
      unsupported ||
      pending ||
      !settings ||
      connectionId(source.getConnection()) !== connection ||
      JSON.stringify([settings.priceOverrides ?? [], settings.modelAliases]) !== over
    )
      return;
    notify("");
    saving.set("saving");
    try {
      const changedAliases = changedPrices(aliases ?? [], checked.aliases);
      const mappings = aliases && changedAliases.length > 0;
      const reply = await source.updateSettings({
        priceOverrides: checked.rows,
        ...(mappings && {
          modelAliases: checked.aliases,
          ...(local && settings.onlyHere && { scope: "here" as const }),
        }),
        changed: {
          priceOverrides: changedPrices(prices, checked.rows),
          ...(mappings && { modelAliases: changedAliases }),
        },
      });
      if (reply.ok) {
        typed.delete(source);
        clearSelection();
        setUndo(undefined);
      }
      notify(reply.ok ? "Saved." : "Save failed. " + plainText(reply.failure.message));
    } catch (error) {
      notify(
        "Save failed. " +
          (error instanceof Error
            ? plainText(error.message)
            : "Check the connection and try again."),
      );
    } finally {
      saving.set("idle");
    }
  }
  return (
    <div className="flex flex-col gap-3">
      <p>
        Shipped price table {date ?? "unknown"}. Prices are in US dollars per million tokens. Saved
        changes affect past and future estimates. Reported costs stay the same. Blank cache prices
        use the input price. Enter 0 for free. Agent-specific rates take precedence.
      </p>
      <datalist id={prefix + "models"}>
        {[...suggestions].map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
      {rows.map((row, index) => (
        <div
          key={index}
          ref={index === selectedIndex ? selectedRow : undefined}
          data-selected={index === selectedIndex || undefined}
          className="action-row data-selected:ring-1 data-selected:ring-accent grid grid-cols-2 gap-2 rounded-card bg-fill p-2"
        >
          {(
            [
              "agent",
              "model",
              ...(aliases ? ["countAs" as const] : []),
              ...(row.countAs ? [] : counts),
            ] as const
          ).map((field) => {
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
                    list={field === "countAs" ? prefix + "models" : undefined}
                    maxLength={field === "model" || field === "countAs" ? 100 : 12}
                    inputMode={field === "model" || field === "countAs" ? "text" : "decimal"}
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
          {row.countAs && (
            <p className="col-span-2 wrap-anywhere">
              {row.model} counts towards {row.countAs}. Clear Count as to use its own price.
            </p>
          )}
          <Button
            disabled={pending}
            className="row-action"
            aria-label={`Reset row ${index + 1}`}
            onClick={() => {
              const removed = !row.countAs || (!row.input && !row.output);
              setUndo({ index, row, removed });
              edit(
                removed
                  ? rows.filter((_, i) => i !== index)
                  : rows.map((r, i) => (i === index ? { ...r, countAs: "" } : r)),
              );
            }}
          >
            Reset
          </Button>
        </div>
      ))}
      {undo && (
        <Button
          disabled={pending}
          onClick={() => {
            edit(rows.toSpliced(undo.index, undo.removed ? 0 : 1, undo.row));
            setUndo(undefined);
          }}
        >
          Undo reset
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={pending || rows.length >= (aliases ? 400 : 200)}
          onClick={() => edit([...rows, blank])}
        >
          Add override
        </Button>
        <Button
          disabled={pending || unsupported || !checked.rows || !changed}
          onClick={() => void save()}
        >
          {pending ? "Saving…" : "Save"}
        </Button>
        {changed && (
          <Button
            disabled={pending}
            onClick={() => {
              clearSelection();
              setUndo(undefined);
              edit(saved);
            }}
          >
            Discard draft
          </Button>
        )}

        <span role="status">{message}</span>
      </div>
    </div>
  );
}
