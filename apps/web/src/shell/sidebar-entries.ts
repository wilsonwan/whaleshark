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

/** Puts an entry in the place of another. */
export function moveSidebarEntry(id: SidebarEntryId, target: SidebarEntryId) {
  const order = [...readSavedSetting("sidebar.order")];
  const to = order.indexOf(target);
  if (id === target || to === -1) return;
  order.splice(order.indexOf(id), 1);
  order.splice(to, 0, id);
  writeSavedSetting("sidebar.order", order);
}
