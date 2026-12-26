import { useEffect, useRef, useState } from "react";
import { useMachineStores } from "../sessions";
import type { Row, Schedules } from "../schedules/source";

export interface AutomationName {
  machine: string;
  id: string;
  name: string;
}

function currentDetail(store: Schedules, row: Row) {
  const detail = store.known(row.id);
  return detail?.updatedAt === row.data.updatedAt ? detail : undefined;
}

/**
  The names of the automations on every connection that has them, read while `active`. `searching`
  is true while a name is still being read.
*/
export function useAutomationNames(active: boolean) {
  const stores = useMachineStores((source) => source.schedules);
  const [, changed] = useState(0);
  const failed = useRef(new Set<Row>());
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    failed.current = new Set();
    const look = () => {
      changed((count) => count + 1);
      for (const { store } of stores)
        for (const row of store.snapshot().rows.values())
          if (
            !currentDetail(store, row) &&
            !failed.current.has(row) &&
            store.snapshot().connection !== undefined
          )
            store.detail(row, controller.signal).then(
              () => changed((count) => count + 1),
              () => {
                if (controller.signal.aborted) return;
                failed.current.add(row);
                changed((count) => count + 1);
              },
            );
    };
    look();
    const stops = stores.map(({ store }) => store.subscribe(look));
    return () => {
      controller.abort();
      for (const stop of stops) stop();
    };
  }, [active, stores]);
  const names: AutomationName[] = [];
  let searching = false;
  for (const { machine, store } of stores) {
    const { rows, connection } = store.snapshot();
    for (const row of rows.values()) {
      const detail = currentDetail(store, row);
      if (detail) names.push({ machine, id: row.id, name: detail.name });
      else if (connection !== undefined && !failed.current.has(row)) searching = true;
    }
  }
  return { names, searching, any: stores.length > 0 };
}
