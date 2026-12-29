import { ConnectionIcon } from "../machines/ConnectionIcon";
import { lazy, Suspense, useEffect, useState } from "react";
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

function usePriceTable(source: SessionSource) {
  const [read, setRead] = useState<{ source: SessionSource; page: Page }>();
  useEffect(() => {
    const query = { ...range(1), by: "model" as const, scope: "all" as const };
    return request(source, query, (result) => setRead({ source, page: append({}, query, result) }));
  }, [source]);
  return read?.source === source ? read.page : undefined;
}

function MachinePrices({ machine }: { machine: PriceMachine }) {
  const settings = useFromSource((state) => machineSettings(state, machine.id));
  const table = usePriceTable(machine.source);
  if (!settings) return <p>Price overrides need a connection whose server has settings.</p>;
  if (!table) return <p role="status">Reading the price table…</p>;
  if (!table.report) return <p role="alert">{table.error}</p>;
  const prices = settings.priceOverrides ?? [];
  return (
    <>
      <SharedOrOnlyHere
        source={machine.source}
        settings={settings}
        names={["priceOverrides"]}
        value={{ priceOverrides: prices }}
        shared="These prices are the same on all your computers."
      />
      <PriceOverrides
        key={JSON.stringify(prices)}
        machine={machine.id}
        connection={machine.connection}
        source={machine.source}
        date={table.report.pricesAsOf}
        prices={prices}
      />
    </>
  );
}

export function PriceEditor({ machines }: { machines: readonly PriceMachine[] }) {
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
        <MachinePrices key={JSON.stringify([machine.id, machine.connection])} machine={machine} />
      </Suspense>
    </>
  );
}
