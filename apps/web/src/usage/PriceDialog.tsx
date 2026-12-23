import { ConnectionIcon } from "../machines/ConnectionIcon";
import { CircleDollarSign } from "lucide-react";
import { useEffect, useState } from "react";
import { useSourceState, type MachineSettings, type SessionSource } from "../sessions";
import { SharedOrOnlyHere } from "../settings";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/SearchSelect";
import { range } from "./dashboard";
import { machineSettings, PriceOverrides } from "./PriceOverrides";
import { append, request, type Page } from "./report-requests";

export interface PriceMachine {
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

function MachinePrices({
  machine,
  settings,
}: {
  machine: PriceMachine;
  settings: MachineSettings | null;
}) {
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

function PriceEditor({ machines }: { machines: readonly PriceMachine[] }) {
  const state = useSourceState();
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
      <MachinePrices
        key={JSON.stringify([machine.id, machine.connection])}
        machine={machine}
        settings={machineSettings(state, machine.id)}
      />
    </>
  );
}

export function PriceDialog({ machines }: { machines: readonly PriceMachine[] }) {
  return (
    <Dialog
      size="large"
      title="Price overrides"
      trigger={<IconButton label="Price overrides" icon={<CircleDollarSign />} />}
    >
      <PriceEditor machines={machines} />
    </Dialog>
  );
}
