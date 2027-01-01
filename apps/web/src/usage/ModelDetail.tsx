import { useContext, type RefObject } from "react";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { EditPrice } from "./PriceDialog";
import { SpeedCost } from "./SpeedCost";
import { cost, tokens, type Row } from "./report";
import { compact } from "./mix";

export function ModelDetail({
  row,
  agent,
  grid,
  close,
}: {
  row: Extract<Row, { model: string | null }>;
  agent: string;
  grid: RefObject<HTMLDivElement | null>;
  close: () => void;
}) {
  const edit = useContext(EditPrice);
  return (
    <Dialog
      open
      title={row.model ?? "Default"}
      finalFocus={grid}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <div className="grid gap-3">
        <p>
          {agent} · {cost(row)}
        </p>
        {row.customPrice && <p>Personal price</p>}
        <p>
          {compact.format(tokens(row))} tokens · Cache hit rate{" "}
          {row.cacheHitRate === null ? "unknown" : (row.cacheHitRate * 100).toFixed(1) + "%"}
        </p>
        <SpeedCost figures={row} />
        {row.model && edit && (
          <Button
            onClick={() => {
              close();
              edit({ agent: row.agent, model: row.model! });
            }}
          >
            {row.priced === "unpriced" ? "Set price" : "Edit price"}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
