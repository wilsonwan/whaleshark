import { useMemo } from "react";
import { readSavedSetting, useSavedSetting, writeSavedSetting } from "../saved-settings/store";

const ids = ["forge", "bots", "automations"] as const;
export type SidebarEntryId = (typeof ids)[number];

const isEntry = (name: string): name is SidebarEntryId => ids.some((id) => id === name);

/** Every entry in its order, with whether it is shown. */
export function useSidebarEntries() {
  const [order] = useSavedSetting("sidebar.order");
  const [forge] = useSavedSetting("sidebar.forge");
  const [bots] = useSavedSetting("sidebar.bots");
  const [automations] = useSavedSetting("sidebar.automations");
  return useMemo(() => {
    const shown = { forge, bots, automations };
    return order.filter(isEntry).map((id) => ({ id, shown: shown[id] }));
  }, [order, forge, bots, automations]);
}

export function moveSidebarEntry(id: SidebarEntryId, by: -1 | 1) {
  const order = [...readSavedSetting("sidebar.order")];
  const entries = order.filter(isEntry);
  const neighbour = entries[entries.indexOf(id) + by];
  if (!neighbour) return;
  const to = order.indexOf(neighbour);
  order.splice(order.indexOf(id), 1);
  order.splice(to, 0, id);
  writeSavedSetting("sidebar.order", order);
}
