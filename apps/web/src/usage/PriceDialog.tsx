import { ConnectionIcon } from "../machines/ConnectionIcon";
import { createContext, lazy, Suspense, useEffect, useState } from "react";
import { useFromSource, type SessionSource } from "../sessions";
import { SharedOrOnlyHere } from "../settings";
import { Select } from "../ui/SearchSelect";
import { range } from "./dashboard";
import { machineSettings } from "./usage";
import { append, request, type Page } from "./report-requests";

const PriceOverrides = lazy(() => import("./PriceOverrides"));

interface PriceMachine {
  id: string;
  name: string;
  source: SessionSource;
  connection: number;
}

export const EditPrice = createContext<((selected: SelectedModel) => void) | null>(null);
export type SelectedModel = { agent: string; model: string };

function usePriceTable(source: SessionSource) {
  const [read, setRead] = useState<{ source: SessionSource; page: Page }>();
  useEffect(() => {
    const query = { ...range(90), by: "model" as const, scope: "all" as const };
    return request(source, query, (result) => setRead({ source, page: append({}, query, result) }));
  }, [source]);
  return read?.source === source ? read.page : undefined;
}

function MachinePrices({ machine, selected }: { machine: PriceMachine; selected?: SelectedModel }) {
  const [message, setMessage] = useState("");
  const [prefill, setPrefill] = useState(selected);
  const settings = useFromSource((state) => machineSettings(state, machine.id));
  const table = usePriceTable(machine.source);
  if (!settings) return <p>Price overrides need a connection whose server has settings.</p>;
  if (!table) return <p role="status">Reading the price table…</p>;
  if (!table.report) return <p role="alert">{table.error}</p>;
  const prices = settings.priceOverrides ?? [];
  const aliases = settings.modelAliases;
  const together =
    aliases !== undefined && (aliases.length > 0 || settings.onlyHere?.includes("modelAliases"));
  const local =
    settings.onlyHere?.includes("priceOverrides") ||
    settings.onlyHere?.includes("modelAliases") ||
    !settings.onlyHere;
  return (
    <>
      <p>
        {machine.name} · {local ? "Prices apply only here" : "Prices apply everywhere"}
      </p>
      {!aliases && <p>Update this server to combine model names. You can still edit prices.</p>}
      <SharedOrOnlyHere
        source={machine.source}
        settings={settings}
        names={together ? ["priceOverrides", "modelAliases"] : ["priceOverrides"]}
        value={{ priceOverrides: prices, ...(together && { modelAliases: aliases }) }}
        shared="These prices are the same on all your computers."
      />
      <PriceOverrides
        key={JSON.stringify([prices, aliases])}
        aliases={aliases}
        selected={prefill}
        known={table.report.rows.flatMap((r) => ("model" in r && r.model ? [r.model] : []))}
        message={message}
        notify={setMessage}
        clearSelection={() => setPrefill(undefined)}
        local={!!local}
        machine={machine.id}
        connection={machine.connection}
        source={machine.source}
        date={table.report.pricesAsOf}
        prices={prices}
      />
    </>
  );
}

export function PriceEditor({
  machines,
  selected,
}: {
  machines: readonly PriceMachine[];
  selected?: SelectedModel;
}) {
  const [chosen, choose] = useState("");
  const machine = machines.find((row) => row.id === chosen) ?? machines[0];
  if (!machine) return <p>Price overrides need a connection that is on.</p>;
  return (
    <>
      {machines.length > 1 && (
        <Select
          aria-label="Price overrides connection"
          items={machines.map((row) => ({
            value: row.id,
            label: row.name,
            icon: <ConnectionIcon machine={row.id} />,
          }))}
          value={machine.id}
          onValueChange={choose}
        />
      )}
      <Suspense fallback={<p role="status">Reading the price table…</p>}>
        <MachinePrices
          key={JSON.stringify([machine.id, machine.connection])}
          machine={machine}
          selected={selected}
        />
      </Suspense>
    </>
  );
}
